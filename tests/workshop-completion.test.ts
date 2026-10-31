import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Scene } from 'three';
import { WorkshopStage } from '../src/workshop/WorkshopStage';
import { PrintController } from '../src/printing/PrintController';
import { PrinterCoordinator } from '../src/backend/PrinterCoordinator';
import type { BackendState, Job } from '../src/backend/protocol';
import type { PrintTask } from '../src/printing/PrintTask';
import type { InteractionSnapshot } from '../src/interaction/InteractionController';

const feedback: InteractionSnapshot = { likes: 0, gifts: 0, effects: [] };
const task = (id: string, tier: 1 | 4 = 4): PrintTask => ({ taskId: id, userId: 'viewer', nickname: '测试观众',
  avatarUrl: '', score: 88, source: 'mock', createdAt: 0, tier, ...(tier === 4 ? { giftId: 'cake' as const } : {}) });

async function withStage(run: (stage: WorkshopStage) => Promise<void>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, strokeRect() {}, fillText() {} }) }),
  } });
  const stage = new WorkshopStage(new Scene());
  try { await run(stage); } finally {
    stage.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete (globalThis as unknown as { document?: Document }).document;
  }
}

const idle = new PrintController().snapshot;
function advance(stage: WorkshopStage, frames: number, paused = false) {
  for (let i = 0; i < frames; i++) stage.update(.1, { ...idle, paused }, feedback);
}

test('空车停靠、缺少头像或装车失败不能产生运输完成回执', async () => withStage(async stage => {
  let callbacks = 0;
  assert.equal(await stage.readyForPrint(task('missing', 1)), true);
  stage.afterDelivery(() => callbacks++);
  advance(stage, 200); advance(stage, 20, true);
  assert.equal(callbacks, 0);

  // Another cargo occupies the wagon, so this attempted handoff is rejected.
  assert.equal(stage.train.load(new Group(), () => {}), true);
  let rejectedReleases = 0;
  stage.deliver(new Group(), () => rejectedReleases++);
  stage.afterDelivery(() => callbacks++);
  stage.train.depart(); advance(stage, 200);
  assert.equal(rejectedReleases, 1);
  assert.equal(stage.train.diagnostics().completedTrips, 1);
  assert.equal(callbacks, 0, 'another cargo trip is not proof that this failed handoff succeeded');
}));

test('第四档完成回执等待关门后站顶开盒结束，暂停冻结等待，整趟只回执一次', async () => withStage(async stage => {
  let callbacks = 0, releases = 0;
  await stage.readyForPrint(task('full-trip'));
  stage.deliver(new Group(), () => releases++);
  stage.afterDelivery(() => callbacks++);
  for (let i = 0; i < 600 && stage.train.phase !== 'roof-opening'; i++) {
    stage.update(.1, idle, feedback);
    assert.equal(callbacks, 0, '进站和开盒前不能回执完成');
  }
  assert.equal(stage.train.phase, 'roof-opening');
  assert.equal(releases, 1, '头像已在站内移交，但还须等礼盒展示完成');
  const beforePause = structuredClone(stage.train.diagnostics());
  advance(stage, 100, true);
  assert.deepEqual(stage.train.diagnostics(), beforePause);
  assert.equal(callbacks, 0);
  advance(stage, 100);
  assert.equal(stage.train.docked, true);
  assert.equal(stage.train.diagnostics().tailVisible, false);
  assert.equal(stage.train.diagnostics().completedTrips, 1);
  assert.equal(callbacks, 1);
  assert.equal(stage.train.presentation, null);
  assert.equal(stage.train.diagnostics().gift.packageVisible, false);
  assert.equal(stage.train.diagnostics().gift.contentVisible, false);
  stage.afterDelivery(() => callbacks++); advance(stage, 20);
  assert.equal(callbacks, 1, 'a stale callback cannot reuse the previous successful trip');
}));

test('reset取消运输回执和已解决但尚未继续的准备，不复活旧尾车', async () => withStage(async stage => {
  const immediate = stage.readyForPrint(task('cancel-before-microtask'));
  stage.reset();
  assert.equal(await immediate, false);
  assert.equal(stage.train.diagnostics().tailVisible, false);

  let callbacks = 0, releases = 0;
  await stage.readyForPrint(task('cancel-during-trip'));
  stage.deliver(new Group(), () => releases++);
  stage.afterDelivery(() => callbacks++);
  const waiting = stage.readyForPrint(task('cancel-waiter'));
  advance(stage, 100);
  stage.reset();
  assert.equal(await waiting, false);
  advance(stage, 300);
  assert.equal(callbacks, 0);
  assert.equal(releases, 1);
  assert.equal(stage.train.diagnostics().tailVisible, false);
  assert.equal(stage.train.hasCargo, false);

  await stage.readyForPrint(task('new-epoch', 1));
  stage.deliver(new Group(), () => releases++);
  stage.afterDelivery(() => callbacks++);
  advance(stage, 200);
  assert.equal(callbacks, 1, 'a fresh generation can still complete normally');
}));

test('真实Coordinator断线暂停工坊运输，重连恢复后才发complete，新epoch取消旧交付', async () => withStage(async stage => {
  const sent: Array<Record<string, unknown>> = [];
  let coordinator: PrinterCoordinator;
  const controller = new PrintController({ hooks: {
    onTaskStart: async task => { await stage.readyForPrint(task); },
    onTaskComplete: task => {
      stage.deliver(new Group(), () => {});
      stage.afterDelivery(() => coordinator.complete(task.taskId));
    },
    onReset: () => stage.reset(),
  } });
  coordinator = new PrinterCoordinator(controller, message => sent.push(message as Record<string, unknown>));
  const job: Job = { task: task('coordinated'), priority: 0, sequence: 1, dispatchId: 'dispatch-1' };
  const state: BackendState = { epoch: 'epoch-1', revision: 1, config: { paused: false, speed: 3, maxWaiting: 30, auto: false, interval: 15 },
    stats: { received: 1, accepted: 1, completed: 0, rejected: 0, duplicate: 0, cleared: 0 }, active: job, waiting: [],
    workerOnline: true, progress: { phase: 'loading', progress: 0 }, users: [] };
  const frame = async () => {
    controller.update(.1); await Promise.resolve(); await Promise.resolve();
    stage.update(.1, controller.snapshot, feedback);
  };
  const completions = () => sent.filter(message => message.type === 'complete');
  coordinator.receiveState(state, 'lease-1');
  for (let i = 0; i < 600 && stage.train.phase !== 'roof-opening'; i++) await frame();
  assert.equal(stage.train.phase, 'roof-opening'); assert.equal(completions().length, 0);
  coordinator.disconnect();
  const progress = stage.train.progress;
  for (let i = 0; i < 200; i++) await frame();
  assert.equal(stage.train.progress, progress); assert.equal(completions().length, 0);
  coordinator.receiveState({ ...state, revision: 2 }, 'lease-2');
  for (let i = 0; i < 600 && completions().length === 0; i++) await frame();
  assert.equal(completions().length, 1);
  assert.equal(completions()[0].lease, 'lease-2');
  assert.equal(stage.train.docked, true); assert.equal(stage.train.diagnostics().tailVisible, false);
  assert.equal(stage.train.diagnostics().completedTrips, 1);

  const next: Job = { task: task('cancelled'), priority: 0, sequence: 2, dispatchId: 'dispatch-2' };
  coordinator.receiveState({ ...state, revision: 3, active: next }, 'lease-2');
  for (let i = 0; i < 600 && stage.train.phase !== 'roof-opening'; i++) await frame();
  assert.equal(stage.train.phase, 'roof-opening');
  coordinator.receiveState({ ...state, epoch: 'epoch-2', active: null }, 'lease-2');
  for (let i = 0; i < 300; i++) await frame();
  assert.equal(completions().length, 1);
  assert.equal(coordinator.pendingCompletion, null);
  assert.equal(stage.train.phase, 'docked'); assert.equal(stage.train.hasCargo, false);
}));
