import type { PrintTask } from '../printing/PrintTask';

const USERS = [
  { userId: 'mock-user-01', nickname: '小岛来信' },
  { userId: 'mock-user-02', nickname: '柚子汽水' },
  { userId: 'mock-user-03', nickname: '日落收藏家' },
  { userId: 'mock-user-04', nickname: '山野有风' },
  { userId: 'mock-user-05', nickname: '一颗橘子' },
  { userId: 'mock-user-06', nickname: '月亮邮递员' },
  { userId: 'mock-user-07', nickname: '慢慢生活' },
  { userId: 'mock-user-08', nickname: '晚风与你' },
] as const;

/** No timers: the application's visible-frame clock also drives simulated input. */
export class MockEventSource {
  private auto = false;
  private intervalSeconds = 4;
  private elapsed = 0;
  private ordinal = 0;
  private readonly instanceId = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  constructor(private readonly emit: (task: PrintTask) => unknown) {}

  get enabled() { return this.auto; }
  get interval() { return this.intervalSeconds; }

  addOne(): PrintTask {
    const index = this.ordinal % USERS.length;
    const user = USERS[index];
    this.ordinal++;
    const task: PrintTask = {
      taskId: `mock-${this.instanceId}-${this.ordinal}`,
      userId: user.userId,
      nickname: user.nickname,
      avatarUrl: `/avatars/photo-${String(index + 1).padStart(2, '0')}.jpg`,
      score: Math.floor(Math.random() * 101),
      source: 'mock',
      createdAt: Date.now(),
    };
    this.emit(task);
    return task;
  }

  addBatch(count = 10): PrintTask[] {
    if (!Number.isInteger(count) || count < 0 || count > 200) throw new RangeError('批量任务数量必须是 0～200 的整数。');
    return Array.from({ length: count }, () => this.addOne());
  }

  setAuto(enabled: boolean) { this.auto = enabled; this.elapsed = 0; }

  setInterval(seconds: number): boolean {
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 15) return false;
    this.intervalSeconds = seconds;
    this.elapsed = 0;
    return true;
  }

  update(deltaSeconds: number) {
    if (!this.auto || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    this.elapsed += Math.min(deltaSeconds, 0.1);
    if (this.elapsed + 1e-9 >= this.intervalSeconds) {
      this.elapsed = Math.max(0, this.elapsed - this.intervalSeconds);
      this.addOne();
    }
  }

  reset() { this.auto = false; this.elapsed = 0; }
}
