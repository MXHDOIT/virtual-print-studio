import test from 'node:test';
import assert from 'node:assert/strict';
import { PrintController } from '../src/printing/PrintController.ts';
import { ProposalNotice, proposalView } from '../src/proposal/ProposalOverlay.ts';
import type { BackendState } from '../src/backend/protocol.ts';

const controller = new PrintController();
const server = (): BackendState => ({
  epoch: 'one', revision: 1, config: { paused: false, speed: 1, maxWaiting: 30, auto: false, interval: 15 },
  stats: { received: 4, accepted: 4, completed: 3, rejected: 0, duplicate: 0, cleared: 0 },
  waiting: [], active: null, workerOnline: true, progress: { phase: 'idle', progress: 0 }, users: [],
});

test('提案后台模式使用真实后台统计，断线不伪装为待机或本地模拟', () => {
  const state = server();
  const view = proposalView({ snapshot: controller.snapshot, serverSource: true, backendState: state, connected: true });
  assert.equal(view.completed, 3);
  assert.equal(view.status, '待机 · 等待参与');
  assert.equal(proposalView({ snapshot: controller.snapshot, serverSource: true }).status, '等待后台连接');
  assert.equal(proposalView({ snapshot: controller.snapshot, serverSource: true, workerBusy: true }).status, '已有打印窗口在线 · 当前窗口未执行');
  state.config.paused = true;
  assert.equal(proposalView({ snapshot: controller.snapshot, serverSource: true, backendState: state, connected: true }).status, '主播已暂停演示');
});

test('提案拒绝提示只对真实新增拒绝出现，并区分队满与其他原因', () => {
  const notice = new ProposalNotice();
  const base = proposalView({ snapshot: controller.snapshot, serverSource: false });
  assert.equal(notice.update(base, 0), '');
  const full = { ...base, rejected: 1, waiting: 30 };
  assert.equal(notice.update(full, 100), '演示队列已满，本次未加入，请稍后参与');
  assert.equal(notice.update(full, 6099), '演示队列已满，本次未加入，请稍后参与');
  assert.equal(notice.update(full, 6100), '');
  assert.equal(notice.update({ ...full, rejected: 2, waiting: 1 }, 6200), '本次请求未加入队列，请查看后台提示');
  assert.equal(notice.update({ ...base, epoch: 'two' }, 6300), '');
});
