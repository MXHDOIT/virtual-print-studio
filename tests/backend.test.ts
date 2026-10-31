import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PrintController } from '../src/printing/PrintController.ts';
import { PrinterCoordinator } from '../src/backend/PrinterCoordinator.ts';
import { BackendPrinter } from '../src/backend/BackendPrinter.ts';
import { isBackendState, type BackendState, type Job } from '../src/backend/protocol.ts';

const job = (id: string, sequence = 1): Job => ({
  task: { taskId: id, userId: 'same-user', nickname: '测试观众', avatarUrl: '', score: 80, source: 'mock', createdAt: 1 },
  priority: 0, sequence, dispatchId: `dispatch-${id}`,
});
const state = (active: Job | null, revision = 1, epoch = 'epoch-1'): BackendState => ({
  epoch, revision, active, waiting: [], workerOnline: true,
  config: { paused: false, speed: 1, maxWaiting: 30, auto: false, interval: 15 },
  stats: { received: 1, accepted: 1, completed: 0, rejected: 0, duplicate: 0, cleared: 0 },
  progress: { phase: 'idle', progress: 0 }, users: [],
});
function setup() {
  const sent: Array<Record<string, unknown>> = [];
  const controller = new PrintController();
  const coordinator = new PrinterCoordinator(controller, message => sent.push(message as Record<string, unknown>));
  return { coordinator, controller, sent };
}

test('后台模式必须收到有效租约才推进打印，同一任务状态重复广播不重复入队', () => {
  const { controller, coordinator } = setup();
  assert.equal(controller.snapshot.paused, true);
  coordinator.receiveState(state(job('a')), '');
  assert.equal(controller.snapshot.received, 0);
  coordinator.receiveState(state(job('a')), 'lease-1');
  coordinator.receiveState(state(job('a'), 2), 'lease-1');
  assert.equal(controller.snapshot.accepted, 1);
  assert.equal(controller.snapshot.paused, false);
  controller.update(.1);
  assert.equal(controller.snapshot.currentTask?.taskId, 'a');
});

test('断线暂停动画，同页重连同一派发继续进度而不重复入队', () => {
  const { controller, coordinator } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  controller.update(.1);
  const before = controller.snapshot.phaseProgress;
  coordinator.disconnect();
  controller.update(.1);
  assert.equal(controller.snapshot.phaseProgress, before);
  coordinator.receiveState(state(job('a'), 2), 'lease-2');
  controller.update(.1);
  assert.equal(controller.snapshot.accepted, 1);
  assert.ok(controller.snapshot.phaseProgress > before);
});

test('完成后断线，用新租约重发完成回执，不能重印同一张卡', () => {
  const { controller, coordinator, sent } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  coordinator.complete('a');
  coordinator.disconnect();
  coordinator.receiveState(state(job('a'), 2), 'lease-2');
  const completions = sent.filter(message => message.type === 'complete');
  assert.equal(completions.length, 2);
  assert.equal(completions[1].lease, 'lease-2');
  assert.equal(completions[1].dispatchId, 'dispatch-a');
  assert.equal(controller.snapshot.accepted, 1);
});

test('新任务 state 先于旧 ack 到达，旧 ack 不清除新任务和新回执', () => {
  const { controller, coordinator, sent } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  coordinator.complete('a');
  coordinator.receiveState(state(job('b', 2), 2), 'lease-1');
  coordinator.complete('b');
  coordinator.acknowledge({ taskId: 'a', dispatchId: 'dispatch-a', accepted: true });
  assert.equal(coordinator.pendingCompletion?.taskId, 'b');
  assert.equal(controller.snapshot.accepted, 2);
  assert.equal(coordinator.sequence, 2);
  assert.equal(sent.at(-1)?.taskId, 'b');
});

test('成功 ack 先于 state 到达，重复旧 state 不重印，也不循环发送回执', () => {
  const { controller, coordinator, sent } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  coordinator.complete('a');
  coordinator.acknowledge({ taskId: 'a', dispatchId: 'dispatch-a', accepted: true });
  coordinator.receiveState(state(job('a'), 2), 'lease-1');
  coordinator.tick(controller.snapshot, Date.now() + 5000);
  assert.equal(sent.filter(message => message.type === 'complete').length, 1);
  assert.equal(controller.snapshot.accepted, 1);
  coordinator.receiveState(state(null, 3), 'lease-1');
  assert.equal(coordinator.pendingCompletion, null);
});

test('后台 reset 更换 epoch 会取消旧任务及未确认回执，旧 ack 无效', () => {
  const { controller, coordinator } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  controller.update(.1);
  coordinator.complete('a');
  coordinator.receiveState(state(null, 1, 'epoch-2'), 'lease-1');
  coordinator.acknowledge({ taskId: 'a', dispatchId: 'dispatch-a', accepted: false });
  assert.equal(controller.snapshot.currentTask, null);
  assert.equal(controller.snapshot.accepted, 0);
  assert.equal(coordinator.pendingCompletion, null);
  assert.equal(coordinator.connected, true);
});

test('图形或可见性暂停优先于远端恢复命令，解除后遵从最新后台状态', () => {
  const { controller, coordinator } = setup();
  coordinator.suspend(true);
  coordinator.receiveState(state(job('a')), 'lease-1');
  assert.equal(controller.snapshot.paused, true);
  const paused = state(job('a'), 2); paused.config.paused = true;
  coordinator.receiveState(paused, 'lease-1');
  coordinator.suspend(false);
  assert.equal(controller.snapshot.paused, true);
  coordinator.receiveState(state(job('a'), 3), 'lease-1');
  assert.equal(controller.snapshot.paused, false);
});

test('旧 revision 不能覆盖新状态，恢复设置从后台读取', () => {
  const { controller, coordinator } = setup();
  const current = state(job('a'), 8); current.config.speed = 3; current.config.paused = true;
  coordinator.receiveState(current, 'lease-1');
  coordinator.receiveState(state(job('b'), 7), 'lease-1');
  assert.equal(controller.snapshot.speed, 3);
  assert.equal(controller.snapshot.paused, true);
  assert.equal(controller.snapshot.waiting[0].taskId, 'a');
});

test('后台拒绝当前回执时暂停，不假报完成；他人任务完成不能发送', () => {
  const { controller, coordinator, sent } = setup();
  coordinator.receiveState(state(job('a')), 'lease-1');
  coordinator.complete('not-a');
  assert.equal(sent.length, 0);
  coordinator.complete('a');
  assert.throws(() => coordinator.acknowledge({ taskId: 'a', dispatchId: 'dispatch-a', accepted: false }));
  assert.equal(controller.snapshot.paused, true);
});

test('协议校验拒绝畸形活动任务和失控速度', () => {
  assert.ok(isBackendState(state(job('a'))));
  assert.ok(isBackendState(state(null)));
  const invalid = state(job('a')); invalid.config.speed = 999;
  assert.equal(isBackendState(invalid), false);
  assert.equal(isBackendState({ ...state(null), active: {} }), false);
  assert.equal(isBackendState({ ...state(null), stats: {} }), false);
  assert.equal(isBackendState({ ...state(null), users: [{}] }), false);
});

test('真实控制器完成一张后，下一条派发保留出卡历史并等待打印头归位', () => {
  let resets = 0;
  let coordinator: PrinterCoordinator;
  const controller = new PrintController({ hooks: {
    onReset: () => { resets++; },
    onTaskComplete: task => coordinator.complete(task.taskId),
  } });
  coordinator = new PrinterCoordinator(controller, () => {});
  coordinator.receiveState(state(job('a')), 'lease-1');
  for (let i = 0; i < 142; i++) controller.update(.1);
  assert.equal(controller.snapshot.phase, 'returning');
  assert.equal(controller.snapshot.completed, 1);
  coordinator.receiveState(state(job('b', 2), 2), 'lease-1');
  assert.equal(resets, 1, '仅初始 epoch 重置场景，不应清除上一张已完成卡片');
  assert.equal(controller.snapshot.phase, 'returning');
  assert.equal(controller.snapshot.waiting[0].taskId, 'b');
  for (let i = 0; i < 12; i++) controller.update(.1);
  assert.equal(controller.snapshot.currentTask?.taskId, 'b');
});

function fakeTransport(t: TestContext) {
  const sockets: FakeSocket[] = [];
  class FakeSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor(readonly url: string) { super(); sockets.push(this); }
    send(_message: string) { /* Only incoming connection transitions matter here. */ }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event('close'));
    }
    receive(message: object) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
  }
  const socketDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'WebSocket', { value: FakeSocket, configurable: true });
  Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1:8080/', protocol: 'http:' }, configurable: true });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  t.after(() => {
    if (socketDescriptor) Object.defineProperty(globalThis, 'WebSocket', socketDescriptor);
    else Reflect.deleteProperty(globalThis, 'WebSocket');
    if (locationDescriptor) Object.defineProperty(globalThis, 'location', locationDescriptor);
    else Reflect.deleteProperty(globalThis, 'location');
  });
  return sockets;
}

test('首次打开的第二执行窗口遇 worker_busy 停止重试，不抢占已有窗口', t => {
  const sockets = fakeTransport(t);
  const controller = new PrintController();
  const backend = new BackendPrinter(controller);
  sockets[0].receive({ type: 'error', code: 'worker_busy', message: '已有打印窗口' });
  t.mock.timers.tick(60000);
  assert.equal(sockets.length, 1);
  assert.equal(controller.snapshot.paused, true);
  assert.equal(backend.diagnostics().workerBusy, true);
  backend.dispose();
});

test('原执行窗口断网重连遇旧租约未释放，退避重试直到恢复且不重印活动任务', t => {
  const sockets = fakeTransport(t);
  const controller = new PrintController();
  const backend = new BackendPrinter(controller);
  sockets[0].receive({ type: 'state', state: state(job('a')), lease: 'lease-1' });
  controller.update(.1);
  const progress = controller.snapshot.phaseProgress;
  sockets[0].close();
  t.mock.timers.tick(1000);
  sockets[1].receive({ type: 'error', code: 'worker_busy', message: '旧连接尚未释放' });
  assert.match(backend.status, /等待旧打印连接释放/);
  controller.update(.1);
  assert.equal(controller.snapshot.phaseProgress, progress);
  t.mock.timers.tick(2000);
  assert.equal(sockets.length, 3);
  sockets[2].receive({ type: 'error', code: 'worker_busy', message: '旧连接尚未释放' });
  t.mock.timers.tick(4000);
  assert.equal(sockets.length, 4);
  sockets[3].receive({ type: 'state', state: state(job('a'), 2), lease: 'lease-2' });
  assert.equal(backend.diagnostics().workerBusy, false);
  assert.equal(backend.diagnostics().connected, true);
  assert.equal(controller.snapshot.accepted, 1);
  controller.update(.1);
  assert.ok(controller.snapshot.phaseProgress > progress);
  backend.dispose();
});
