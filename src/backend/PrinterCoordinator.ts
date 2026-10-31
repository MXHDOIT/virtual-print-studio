import type { PrintSnapshot } from '../printing/PrintController';
import type { PrintTask } from '../printing/PrintTask';
import type { BackendState, Completion, Job } from './protocol';

interface AnimationController {
  reset(): void;
  enqueue(task: PrintTask): { accepted: boolean; reason?: string };
  setPaused(paused: boolean): void;
  setSpeed(speed: number): boolean;
}

/** Coordinates acknowledged jobs, without making transport or rendering own the queue. */
export class PrinterCoordinator {
  state: BackendState | null = null;
  private lease = '';
  private ready = false;
  private suspended = false;
  private delivered: Job | null = null;
  private pending: Omit<Completion, 'lease'> | null = null;
  private acknowledged = false;
  private lastSentAt = 0;

  constructor(private readonly controller: AnimationController, private readonly send: (message: object) => void) {
    controller.setPaused(true);
  }

  get connected() { return this.ready; }
  get sequence() { return this.delivered?.sequence; }
  get pendingCompletion() { return this.pending ? { ...this.pending } : null; }

  receiveState(state: BackendState, lease: string) {
    if (!lease) return;
    if (this.state?.epoch === state.epoch && state.revision < this.state.revision) return;
    const reconnecting = !this.ready || this.lease !== lease;
    const newEpoch = this.state?.epoch !== state.epoch;
    if (newEpoch) {
      this.controller.reset();
      this.delivered = null;
      this.pending = null;
      this.acknowledged = false;
    }
    this.state = state;
    this.lease = lease;
    this.ready = true;
    this.controller.setSpeed(state.config.speed);

    const incoming = state.active;
    if (incoming?.dispatchId !== this.delivered?.dispatchId) {
      // A different authoritative task proves the previous completion was consumed.
      if (this.delivered && !this.pending && !newEpoch) {
        // Defensive recovery if a job was replaced without a completion acknowledgement.
        this.controller.reset();
      }
      this.pending = null;
      this.acknowledged = false;
      this.delivered = incoming;
      if (incoming) {
        const result = this.controller.enqueue(incoming.task);
        if (!result.accepted) {
          this.disconnect();
          throw new Error(result.reason ?? '打印客户端无法接收后台任务。');
        }
      }
    }
    this.applyPause();
    if (this.pending && reconnecting) { this.acknowledged = false; this.sendCompletion(); }
  }

  complete(taskId: string) {
    if (!this.state || !this.delivered || this.delivered.task.taskId !== taskId) return;
    this.pending = { type: 'complete', epoch: this.state.epoch, dispatchId: this.delivered.dispatchId, taskId };
    this.acknowledged = false;
    this.sendCompletion();
  }

  acknowledge(message: { taskId: string; dispatchId: string; accepted: boolean }) {
    if (message.taskId !== this.pending?.taskId || message.dispatchId !== this.pending.dispatchId) return;
    if (message.accepted) {
      // Retain the completed dispatch until state advances, preventing same-state replay.
      this.lastSentAt = Date.now();
      this.acknowledged = true;
    } else {
      this.disconnect();
      throw new Error('后台未接受打印完成回执，已暂停，等待重新同步。');
    }
  }

  disconnect() { this.ready = false; this.lease = ''; this.applyPause(); }
  suspend(suspended: boolean) { this.suspended = suspended; this.applyPause(); }

  tick(snapshot: PrintSnapshot, now = Date.now()) {
    if (!this.ready || !this.state || !this.delivered) return;
    if (this.pending) {
      if (!this.acknowledged && now - this.lastSentAt >= 2000) this.sendCompletion();
      return;
    }
    if (now - this.lastSentAt < 1000) return;
    this.lastSentAt = now;
    const isActive = snapshot.currentTask?.taskId === this.delivered.task.taskId;
    this.send({ type: 'progress', epoch: this.state.epoch, dispatchId: this.delivered.dispatchId, lease: this.lease,
      phase: isActive ? snapshot.phase : 'loading', progress: isActive ? snapshot.printProgress : 0 });
  }

  private sendCompletion() {
    if (!this.ready || !this.pending || !this.lease) return;
    this.lastSentAt = Date.now();
    this.send({ ...this.pending, lease: this.lease });
  }
  private applyPause() { this.controller.setPaused(!this.ready || this.suspended || !this.state || this.state.config.paused); }
}
