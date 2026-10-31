import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { PrintController, type PrintPhase } from '../src/printing/PrintController';
import type { PrintTask } from '../src/printing/PrintTask';
import { MockEventSource } from '../src/events/MockEventSource';

const task = (id: string, overrides: Partial<PrintTask> = {}): PrintTask => ({
  taskId: id,
  userId: `user-${id}`,
  nickname: `观众${id}`,
  avatarUrl: '/avatars/avatar-01.svg',
  score: 88,
  source: 'mock',
  createdAt: 1000,
  ...overrides,
});

function advance(controller: PrintController, seconds: number, step = 0.05) {
  const steps = Math.ceil(seconds / step);
  for (let index = 0; index < steps; index++) controller.update(Math.min(step, seconds - index * step));
}

function untilPhase(controller: PrintController, phase: PrintPhase) {
  for (let index = 0; index < 2000; index++) {
    if (controller.snapshot.phase === phase) return;
    controller.update(0.05);
  }
  assert.fail(`打印状态没有进入 ${phase}，实际为 ${controller.snapshot.phase}`);
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test('按 FIFO 连续处理任务，单台打印机只领取一个任务', () => {
  const starts: string[] = [];
  const completions: string[] = [];
  const sequences: number[] = [];
  const controller = new PrintController({
    hooks: {
      onTaskStart: (current, sequence) => { starts.push(current.taskId); sequences.push(sequence); },
      onTaskComplete: current => { completions.push(current.taskId); },
    },
  });
  for (const id of ['A', 'B', 'C']) assert.equal(controller.enqueue(task(id)).accepted, true);
  assert.equal(controller.snapshot.waiting.length, 3);
  controller.update(0.05);
  assert.deepEqual(starts, ['A']);
  assert.equal(controller.snapshot.currentTask?.taskId, 'A');
  assert.deepEqual(controller.snapshot.waiting.map(item => item.taskId), ['B', 'C']);
  untilPhase(controller, 'idle');
  assert.deepEqual(starts, ['A', 'B', 'C']);
  assert.deepEqual(completions, ['A', 'B', 'C']);
  assert.deepEqual(sequences, [1, 2, 3]);
  assert.equal(controller.snapshot.completed, 3);
  assert.equal(controller.snapshot.currentTask, null);
  assert.equal(controller.snapshot.phase, 'idle');
  assert.equal(controller.snapshot.waiting.length, 0);
});

test('累计完成数在出卡结束增加，回位阶段没有当前打印任务', () => {
  let callbackCount = 0;
  const controller = new PrintController({ hooks: { onTaskComplete: () => { callbackCount++; } } });
  controller.enqueue(task('A'));
  untilPhase(controller, 'ejecting');
  assert.equal(controller.snapshot.completed, 0);
  assert.equal(controller.snapshot.currentTask?.taskId, 'A');
  untilPhase(controller, 'returning');
  assert.equal(controller.snapshot.completed, 1);
  assert.equal(controller.snapshot.currentTask, null);
  assert.equal(callbackCount, 1);
  advance(controller, 10);
  assert.equal(callbackCount, 1);
});

test('等待队列满时拒绝新任务，活动任务不占等待容量', () => {
  const controller = new PrintController({ maxWaiting: 2 });
  controller.enqueue(task('A'));
  controller.enqueue(task('B'));
  const rejection = controller.enqueue(task('C'));
  assert.equal(rejection.accepted, false);
  assert.ok(rejection.reason);
  assert.deepEqual(controller.snapshot.waiting.map(item => item.taskId), ['A', 'B']);
  controller.update(0.05);
  assert.equal(controller.enqueue(task('D')).accepted, true);
  assert.deepEqual(controller.snapshot.waiting.map(item => item.taskId), ['B', 'D']);
  assert.equal(controller.snapshot.received, 4);
  assert.equal(controller.snapshot.accepted, 3);
  assert.equal(controller.snapshot.rejected, 1);
  assert.ok(controller.snapshot.lastRejection);
});

test('相同 userId 可以重复打印，活动和等待中的重复 taskId 被拒绝', () => {
  const controller = new PrintController();
  assert.equal(controller.enqueue(task('A', { userId: 'same-user' })).accepted, true);
  assert.equal(controller.enqueue(task('B', { userId: 'same-user' })).accepted, true);
  assert.equal(controller.enqueue(task('A')).accepted, false);
  controller.update(0.05);
  assert.equal(controller.enqueue(task('A')).accepted, false);
  advance(controller, 30);
  assert.equal(controller.snapshot.completed, 2);
  assert.equal(controller.enqueue(task('A')).accepted, true);
});

test('缩小队列不能丢弃已有任务，非法容量保持原配置', () => {
  const controller = new PrintController({ maxWaiting: 3 });
  for (const id of ['A', 'B', 'C']) controller.enqueue(task(id));
  assert.equal(controller.setMaxWaiting(2), false);
  assert.equal(controller.snapshot.maxWaiting, 3);
  assert.equal(controller.snapshot.waiting.length, 3);
  for (const value of [0, 201, 1.5, NaN, Infinity]) assert.equal(controller.setMaxWaiting(value), false);
  assert.equal(controller.setMaxWaiting(5), true);
  assert.equal(controller.snapshot.maxWaiting, 5);
});

test('暂停冻结打印进度，允许继续接收，恢复后接着打印', () => {
  const controller = new PrintController();
  controller.enqueue(task('A'));
  untilPhase(controller, 'printing');
  advance(controller, 1);
  controller.setPaused(true);
  const paused = controller.snapshot;
  controller.enqueue(task('B'));
  advance(controller, 30);
  assert.equal(controller.snapshot.phase, paused.phase);
  assert.equal(controller.snapshot.phaseProgress, paused.phaseProgress);
  assert.equal(controller.snapshot.printProgress, paused.printProgress);
  assert.equal(controller.snapshot.completed, 0);
  assert.equal(controller.snapshot.waiting.length, 1);
  controller.setPaused(false);
  advance(controller, 1);
  assert.ok(controller.snapshot.printProgress > paused.printProgress);
  advance(controller, 30);
  assert.equal(controller.snapshot.completed, 2);
});

test('改变打印速度不中断进度，事件输入数量不改变当前任务速度', () => {
  const first = new PrintController();
  const second = new PrintController();
  first.enqueue(task('A'));
  second.enqueue(task('A'));
  untilPhase(first, 'printing');
  untilPhase(second, 'printing');
  const initial = first.snapshot.printProgress;
  advance(first, 1);
  for (let index = 0; index < 20; index++) second.enqueue(task(`queued-${index}`));
  advance(second, 1);
  assert.ok(Math.abs(first.snapshot.printProgress - second.snapshot.printProgress) < 1e-9);
  const beforeSpeed = first.snapshot.printProgress;
  assert.equal(first.setSpeed(2), true);
  assert.equal(first.snapshot.printProgress, beforeSpeed);
  advance(first, 1);
  const normalIncrement = beforeSpeed - initial;
  const fastIncrement = first.snapshot.printProgress - beforeSpeed;
  assert.ok(Math.abs(fastIncrement - normalIncrement * 2) < 1e-9);
  for (const value of [0, 0.2, 4, NaN, Infinity]) assert.equal(first.setSpeed(value), false);
  assert.equal(first.snapshot.speed, 2);
});

test('清空等待只取消尚未开始的任务并维护统计', () => {
  const controller = new PrintController();
  for (const id of ['A', 'B', 'C']) controller.enqueue(task(id));
  controller.update(0.05);
  assert.equal(controller.clearWaiting(), 2);
  assert.equal(controller.snapshot.currentTask?.taskId, 'A');
  assert.equal(controller.snapshot.waiting.length, 0);
  assert.equal(controller.snapshot.cleared, 2);
  assert.equal(controller.snapshot.accepted, 3);
  advance(controller, 15);
  assert.equal(controller.snapshot.completed, 1);
  assert.equal(controller.clearWaiting(), 0);
});

test('异步素材准备完成前不推进打印，暂停期间完成准备不会移动', async () => {
  let resolveLoading!: () => void;
  let starts = 0;
  const controller = new PrintController({
    hooks: { onTaskStart: () => { starts++; return new Promise<void>(resolve => { resolveLoading = resolve; }); } },
  });
  controller.enqueue(task('A'));
  controller.update(0.05);
  assert.equal(controller.snapshot.phase, 'loading');
  advance(controller, 20);
  assert.equal(controller.snapshot.phase, 'loading');
  assert.equal(controller.snapshot.phaseProgress, 0);
  assert.equal(starts, 1);
  controller.setPaused(true);
  resolveLoading();
  await flushPromises();
  const phaseProgress = controller.snapshot.phaseProgress;
  advance(controller, 5);
  assert.equal(controller.snapshot.phaseProgress, phaseProgress);
  assert.equal(controller.snapshot.completed, 0);
  controller.setPaused(false);
  advance(controller, 15);
  assert.equal(controller.snapshot.completed, 1);
});

test('重置使旧的异步准备结果失效，不会复活旧任务或破坏新任务', async () => {
  let resolveOld!: () => void;
  let resets = 0;
  const controller = new PrintController({
    maxWaiting: 7,
    hooks: {
      onTaskStart: current => current.taskId === 'old'
        ? new Promise<void>(resolve => { resolveOld = resolve; })
        : undefined,
      onReset: () => { resets++; },
    },
  });
  controller.setSpeed(2);
  controller.enqueue(task('old'));
  controller.update(0.05);
  controller.enqueue(task('waiting'));
  controller.setPaused(true);
  controller.reset();
  const reset = controller.snapshot;
  assert.equal(reset.phase, 'idle');
  assert.equal(reset.currentTask, null);
  assert.equal(reset.waiting.length, 0);
  assert.equal(reset.received + reset.accepted + reset.rejected + reset.completed + reset.cleared, 0);
  assert.equal(reset.paused, false);
  assert.equal(reset.speed, 2);
  assert.equal(reset.maxWaiting, 7);
  assert.equal(resets, 1);
  controller.enqueue(task('new'));
  controller.update(0.05);
  resolveOld();
  await flushPromises();
  assert.equal(controller.snapshot.currentTask?.taskId, 'new');
  assert.equal(controller.snapshot.received, 1);
  advance(controller, 10);
  assert.equal(controller.snapshot.completed, 1);
});

test('素材准备拒绝或同步异常不会让打印机永久停在 loading', async () => {
  for (const asynchronous of [false, true]) {
    const controller = new PrintController({ hooks: {
      onTaskStart: () => {
        if (asynchronous) return Promise.reject(new Error('avatar unavailable'));
        throw new Error('avatar unavailable');
      },
    } });
    controller.enqueue(task('A'));
    assert.doesNotThrow(() => controller.update(0.05));
    await flushPromises();
    advance(controller, 15);
    assert.equal(controller.snapshot.completed, 1);
  }
});

test('非有限时间被忽略，后台恢复的大增量最多推进 0.1 秒', () => {
  const controller = new PrintController();
  controller.enqueue(task('A'));
  untilPhase(controller, 'printing');
  const before = controller.snapshot.printProgress;
  for (const value of [0, -1, NaN, Infinity, -Infinity]) controller.update(value);
  assert.equal(controller.snapshot.printProgress, before);
  controller.update(120);
  assert.ok(controller.snapshot.printProgress - before <= 0.010000001);
  assert.ok(controller.snapshot.printProgress > before);
});

test('同等时间增量得到一致进度，动画不依赖刷新率', () => {
  const first = new PrintController();
  const second = new PrintController();
  first.enqueue(task('A'));
  second.enqueue(task('A'));
  advance(first, 5, 1 / 30);
  advance(second, 5, 1 / 120);
  assert.equal(first.snapshot.phase, second.snapshot.phase);
  assert.ok(Math.abs(first.snapshot.printProgress - second.snapshot.printProgress) < 0.004);
});

test('拒绝无效任务数据，评分边界和默认头像可用', () => {
  const controller = new PrintController();
  const invalid: unknown[] = [
    null,
    {},
    task('A', { taskId: '' }),
    task('A', { userId: ' ' }),
    task('A', { nickname: '' }),
    task('A', { score: NaN }),
    task('A', { score: Infinity }),
    task('A', { score: -1 }),
    task('A', { score: 101 }),
    task('A', { createdAt: NaN }),
    task('A', { createdAt: -1 }),
    { ...task('A'), source: 'unknown' },
    { ...task('A'), avatarUrl: 123 },
  ];
  for (const value of invalid) assert.equal(controller.enqueue(value as PrintTask).accepted, false);
  assert.equal(controller.snapshot.received, invalid.length);
  assert.equal(controller.snapshot.rejected, invalid.length);
  assert.equal(controller.snapshot.accepted, 0);
  assert.equal(controller.enqueue(task('zero', { score: 0, avatarUrl: '' })).accepted, true);
  assert.equal(controller.enqueue(task('hundred', { score: 100 })).accepted, true);
});

test('模拟事件支持单个、十个、自动产生及本地头像，重置后任务标识不复用', () => {
  const emitted: PrintTask[] = [];
  const source = new MockEventSource(current => emitted.push(current));
  assert.equal(source.enabled, false);
  const single = source.addOne();
  const batch = source.addBatch();
  assert.equal(batch.length, 10);
  assert.equal(emitted.length, 11);
  assert.equal(single, emitted[0]);
  assert.equal(new Set(emitted.map(item => item.taskId)).size, 11);
  for (const item of emitted) {
    assert.equal(item.source, 'mock');
    assert.match(item.avatarUrl, /^\/avatars\/photo-0[1-8]\.jpg$/);
    assert.ok(existsSync(new URL(`../public${item.avatarUrl}`, import.meta.url)), `本地头像不存在：${item.avatarUrl}`);
    assert.ok(item.nickname);
    assert.ok(item.score >= 0 && item.score <= 100);
    assert.ok(Number.isFinite(item.createdAt));
  }
  assert.equal(source.setInterval(1), true);
  for (const value of [0, 16, NaN, Infinity]) assert.equal(source.setInterval(value), false);
  assert.equal(source.interval, 1);
  source.setAuto(true);
  for (let index = 0; index < 11; index++) source.update(0.1);
  assert.equal(emitted.length, 12);
  source.setAuto(false);
  for (let index = 0; index < 30; index++) source.update(0.1);
  assert.equal(emitted.length, 12);
  source.reset();
  assert.equal(source.enabled, false);
  source.addOne();
  assert.equal(new Set(emitted.map(item => item.taskId)).size, emitted.length);
});

test('自动事件忽略非法时间，恢复标签页时不会补发大量事件', () => {
  let count = 0;
  const source = new MockEventSource(() => { count++; });
  source.setInterval(1);
  source.setAuto(true);
  for (const value of [NaN, Infinity, -1, 0]) source.update(value);
  assert.equal(count, 0);
  source.update(120);
  assert.equal(count, 0);
  for (let index = 0; index < 11; index++) source.update(0.1);
  assert.equal(count, 1);
});

test('30 分钟逻辑时间压力模拟：队列有界、统计守恒且持续完成任务', () => {
  const controller = new PrintController({ maxWaiting: 5 });
  let nextId = 0;
  // Only the state machine is accelerated here; this is not a real-time rendering soak test.
  for (let tick = 0; tick < 30 * 60 * 20; tick++) {
    if (tick % 5 === 0) controller.enqueue(task(`stress-${nextId++}`));
    if (tick % 1400 === 1399) controller.clearWaiting();
    controller.update(0.05);
    const state = controller.snapshot;
    assert.ok(state.waiting.length <= 5);
    assert.equal(state.received, state.accepted + state.rejected);
    assert.equal(state.accepted, state.completed + state.cleared + state.waiting.length + Number(state.currentTask !== null));
    assert.ok(state.phaseProgress >= 0 && state.phaseProgress <= 1);
    assert.ok(state.printProgress >= 0 && state.printProgress <= 1);
  }
  assert.ok(controller.snapshot.completed > 100);
  assert.ok(controller.snapshot.rejected > 0);
  assert.ok(controller.snapshot.cleared > 0);
});
