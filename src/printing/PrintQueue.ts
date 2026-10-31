import { validatePrintTask, type EnqueueResult, type PrintTask } from './PrintTask';

/** Bounded FIFO; capacity applies only to waiting tasks, not the active task. */
export class PrintQueue {
  private readonly tasks: PrintTask[] = [];
  private readonly taskIds = new Set<string>();
  private waitingSnapshot: readonly PrintTask[] = Object.freeze([]);
  private limit: number;

  constructor(maxWaiting = 30) {
    if (!PrintQueue.validLimit(maxWaiting)) throw new RangeError('最大等待数量必须是 1～200 的整数。');
    this.limit = maxWaiting;
  }

  get size() { return this.tasks.length; }
  get maxWaiting() { return this.limit; }
  get waiting() { return this.waitingSnapshot; }

  has(taskId: string) { return this.taskIds.has(taskId); }

  enqueue(task: PrintTask): EnqueueResult {
    if (!validatePrintTask(task)) return { accepted: false, reason: '任务格式无效；昵称不能为空，评分必须在 0～100 之间。' };
    if (this.taskIds.has(task.taskId)) return { accepted: false, reason: '相同 taskId 的任务正在等待。' };
    if (this.tasks.length >= this.limit) return { accepted: false, reason: `等待队列已满（${this.limit}）；新任务已拒绝。` };
    // Snapshot the input so producers cannot mutate queued or active tasks afterwards.
    const accepted = Object.freeze({
      taskId: task.taskId, userId: task.userId, nickname: task.nickname,
      avatarUrl: task.avatarUrl, score: task.score, source: task.source, createdAt: task.createdAt,
      ...(task.tier !== undefined ? { tier: task.tier } : {}),
      ...(task.giftId !== undefined ? { giftId: task.giftId } : {}),
    });
    this.tasks.push(accepted);
    this.taskIds.add(accepted.taskId);
    this.refreshSnapshot();
    return { accepted: true };
  }

  dequeue(): PrintTask | undefined {
    const task = this.tasks.shift();
    if (task) {
      this.taskIds.delete(task.taskId);
      this.refreshSnapshot();
    }
    return task;
  }

  setMaxWaiting(maxWaiting: number): boolean {
    if (!PrintQueue.validLimit(maxWaiting) || maxWaiting < this.tasks.length) return false;
    this.limit = maxWaiting;
    return true;
  }

  clear(): number {
    const cleared = this.tasks.length;
    this.tasks.length = 0;
    this.taskIds.clear();
    this.refreshSnapshot();
    return cleared;
  }

  private refreshSnapshot() { this.waitingSnapshot = Object.freeze(this.tasks.slice()); }

  private static validLimit(value: number) { return Number.isInteger(value) && value >= 1 && value <= 200; }
}
