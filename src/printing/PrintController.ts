import { PrintQueue } from './PrintQueue';
import { validatePrintTask, type EnqueueResult, type PrintTask } from './PrintTask';

export type PrintPhase = 'idle' | 'loading' | 'feeding' | 'printing' | 'ejecting' | 'returning';

export interface PrintSnapshot {
  phase: PrintPhase;
  phaseProgress: number;
  printProgress: number;
  paused: boolean;
  speed: number;
  currentTask: PrintTask | null;
  sequence: number;
  waiting: readonly PrintTask[];
  maxWaiting: number;
  received: number;
  accepted: number;
  completed: number;
  rejected: number;
  cleared: number;
  lastRejection: string | null;
}

export interface PrintControllerHooks {
  onTaskStart?: (task: PrintTask, sequence: number) => void | Promise<void>;
  onTaskComplete?: (task: PrintTask, sequence: number) => void;
  onReset?: () => void;
}

export interface PrintControllerOptions {
  maxWaiting?: number;
  hooks?: PrintControllerHooks;
}

export const PHASE_SECONDS = Object.freeze({ feeding: 1.2, printing: 10, ejecting: 3, returning: 1.1 });

/** The sole owner of task state. Rendering observes snapshots and never advances jobs. */
export class PrintController {
  private readonly queue: PrintQueue;
  private readonly hooks: PrintControllerHooks;
  private phase: PrintPhase = 'idle';
  private phaseElapsed = 0;
  private paused = false;
  private speed = 1;
  private currentTask: PrintTask | null = null;
  private sequence = 0;
  private generation = 0;
  private received = 0;
  private accepted = 0;
  private completed = 0;
  private rejected = 0;
  private cleared = 0;
  private lastRejection: string | null = null;

  constructor(options: PrintControllerOptions = {}) {
    this.queue = new PrintQueue(options.maxWaiting);
    this.hooks = options.hooks ?? {};
  }

  get snapshot(): PrintSnapshot {
    const phaseProgress = this.phase === 'idle' || this.phase === 'loading'
      ? 0 : Math.min(1, this.phaseElapsed / PHASE_SECONDS[this.phase]);
    return {
      phase: this.phase,
      phaseProgress,
      printProgress: this.phase === 'printing' ? phaseProgress : this.phase === 'ejecting' || this.phase === 'returning' ? 1 : 0,
      paused: this.paused, speed: this.speed, currentTask: this.currentTask, sequence: this.sequence,
      waiting: this.queue.waiting, maxWaiting: this.queue.maxWaiting,
      received: this.received, accepted: this.accepted, completed: this.completed,
      rejected: this.rejected, cleared: this.cleared, lastRejection: this.lastRejection,
    };
  }

  enqueue(task: PrintTask): EnqueueResult {
    this.received++;
    let result: EnqueueResult;
    if (!validatePrintTask(task)) result = { accepted: false, reason: '任务格式无效；昵称不能为空，评分必须在 0～100 之间。' };
    else if (this.currentTask?.taskId === task.taskId) result = { accepted: false, reason: '相同 taskId 的任务正在打印。' };
    else result = this.queue.enqueue(task);
    if (result.accepted) this.accepted++;
    else { this.rejected++; this.lastRejection = result.reason ?? '任务已拒绝。'; }
    return result;
  }

  /** Invalid or suspended time is never accumulated into a future catch-up burst. */
  update(deltaSeconds: number) {
    if (this.paused || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const generation = this.generation;
    let remaining = Math.min(deltaSeconds, 0.1) * this.speed;
    if (this.phase === 'idle') this.takeNext();
    if (generation !== this.generation) return;
    while (remaining > 0 && this.phase !== 'idle' && this.phase !== 'loading' && !this.paused) {
      const duration = PHASE_SECONDS[this.phase];
      const elapsed = Math.min(remaining, duration - this.phaseElapsed);
      this.phaseElapsed += elapsed;
      remaining -= elapsed;
      if (this.phaseElapsed + 1e-9 < duration) break;
      this.finishPhase();
      if (generation !== this.generation) return;
    }
  }

  setPaused(paused: boolean) { this.paused = paused; }

  setSpeed(speed: number): boolean {
    if (!Number.isFinite(speed) || speed < 0.25 || speed > 3) return false;
    this.speed = speed;
    return true;
  }

  setMaxWaiting(maxWaiting: number): boolean { return this.queue.setMaxWaiting(maxWaiting); }

  clearWaiting(): number {
    const count = this.queue.clear();
    this.cleared += count;
    return count;
  }

  reset() {
    // Invalidate pending avatar promises before exposing the empty state to renderers.
    this.generation++;
    this.queue.clear();
    this.currentTask = null;
    this.phase = 'idle';
    this.phaseElapsed = 0;
    this.paused = false;
    this.sequence = this.received = this.accepted = this.completed = this.rejected = this.cleared = 0;
    this.lastRejection = null;
    this.hooks.onReset?.();
  }

  private takeNext() {
    const task = this.queue.dequeue();
    if (!task) { this.phase = 'idle'; this.phaseElapsed = 0; return; }
    this.currentTask = task;
    this.sequence++;
    this.phase = 'loading';
    this.phaseElapsed = 0;
    const generation = this.generation;
    const ready = () => {
      if (generation !== this.generation || this.currentTask !== task || this.phase !== 'loading') return;
      this.phase = 'feeding';
      this.phaseElapsed = 0;
    };
    try {
      const preparation = this.hooks.onTaskStart?.(task, this.sequence);
      if (preparation && typeof preparation.then === 'function') {
        // CardRenderer owns avatar fallback; rejected preparation must not wedge the queue.
        void preparation.then(ready, ready);
      } else ready();
    } catch {
      ready();
    }
  }

  private finishPhase() {
    this.phaseElapsed = 0;
    switch (this.phase) {
      case 'feeding': this.phase = 'printing'; break;
      case 'printing': this.phase = 'ejecting'; break;
      case 'ejecting': {
        const task = this.currentTask;
        this.currentTask = null;
        this.phase = 'returning';
        if (task) {
          this.completed++;
          try { this.hooks.onTaskComplete?.(task, this.sequence); } catch { /* Keep the machine progressing if a presentation hook fails. */ }
        }
        break;
      }
      case 'returning': this.takeNext(); break;
    }
  }
}
