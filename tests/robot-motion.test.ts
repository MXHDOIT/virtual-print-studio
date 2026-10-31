import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionController } from '../src/interaction/InteractionController.ts';
import type { InteractionKind, InteractionState } from '../src/backend/protocol.ts';
import { RobotMotion, ROBOT_DURATIONS } from '../src/workshop/robotMotion.ts';

function initial(): InteractionState {
  return { revision: 0, likes: 0, gifts: 0, channels: {
    like: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
    sparkle: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
    halo: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
    celebration: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
  } };
}

function add(state: InteractionState, kind: InteractionKind, count = 1, nickname = '测试观众'): InteractionState {
  const next = structuredClone(state);
  next.revision++;
  next.channels[kind].sequence++;
  next.channels[kind].total += count;
  next.channels[kind].count = count;
  next.channels[kind].nickname = nickname;
  if (kind === 'like') next.likes += count;
  else next.gifts += count;
  return next;
}

function harness(baseline = initial()) {
  let state = baseline;
  const control = new InteractionController();
  const motion = new RobotMotion();
  control.sync('test', state);
  motion.observe(control.snapshot);
  return {
    motion, control,
    emit(kind: InteractionKind, count = 1, nickname = '测试观众') {
      state = add(state, kind, count, nickname);
      control.sync('test', state);
      motion.observe(control.snapshot);
    },
    step(frames: number, dt = .1) {
      for (let index = 0; index < frames; index++) {
        control.update(dt);
        motion.observe(control.snapshot);
        motion.update(dt);
      }
    },
  };
}

test('机器人首次收到累计历史时不补播礼物或点赞', () => {
  const old = add(add(initial(), 'halo', 8), 'like', 37);
  const { motion } = harness(old);
  assert.equal(motion.snapshot.active, null);
  assert.equal(motion.snapshot.waiting.length, 0);
  assert.equal(motion.snapshot.likes, 37);
  assert.equal(motion.snapshot.likeRemaining, 0);
  assert.equal(motion.snapshot.processed, 0);
});

test('连续状态快照与其拷贝不重启同一段机械送礼动作', () => {
  const h = harness();
  h.emit('halo');
  const processed = h.motion.snapshot.processed;
  const frozen = h.control.snapshot;
  for (let index = 0; index < 5; index++) {
    h.motion.observe(structuredClone(frozen));
    h.motion.update(.1);
  }
  assert.equal(h.motion.snapshot.active?.kind, 'halo');
  assert.ok(Math.abs(h.motion.snapshot.active!.elapsed - .5) < 1e-9);
  assert.equal(h.motion.snapshot.active?.count, 1);
  assert.equal(h.motion.snapshot.processed, processed);
  assert.equal(h.motion.snapshot.waiting.length, 0);
});

test('同类新礼物只合并新增数量，不重置正在执行的动作时间', () => {
  const h = harness();
  h.emit('halo', 1, '观众甲');
  h.step(5);
  const elapsed = h.motion.snapshot.active!.elapsed;
  h.emit('halo', 2, '观众乙');
  assert.equal(h.control.snapshot.effects[0].count, 3);
  assert.equal(h.motion.snapshot.active?.count, 3);
  assert.equal(h.motion.snapshot.active?.elapsed, elapsed);
  assert.equal(h.motion.snapshot.active?.merged, true);
  assert.equal(h.motion.snapshot.active?.nickname, '');
  assert.equal(h.motion.snapshot.waiting.length, 0);
});

test('上游一秒礼物提示结束后，物流车仍完成自己的完整行程', () => {
  const h = harness();
  h.emit('halo');
  h.step(15);
  assert.equal(h.control.snapshot.effects.length, 0);
  assert.equal(h.motion.snapshot.active?.kind, 'halo');
  assert.ok(h.motion.snapshot.active!.elapsed >= 1.49);
  h.step(Math.ceil(ROBOT_DURATIONS.halo / .1) + 1);
  assert.equal(h.motion.snapshot.active, null);
  assert.equal(h.motion.snapshot.waiting.length, 0);
});

test('上游效果消失后同类事件再次出现，仍合并到运行中的物流车', () => {
  const h = harness();
  h.emit('halo', 2, '观众甲');
  h.step(12);
  assert.equal(h.control.snapshot.effects.length, 0);
  const elapsed = h.motion.snapshot.active!.elapsed;
  h.emit('halo', 1, '观众乙');
  assert.equal(h.motion.snapshot.active?.count, 3);
  assert.equal(h.motion.snapshot.active?.elapsed, elapsed);
  assert.equal(h.motion.snapshot.active?.merged, true);
  assert.equal(h.motion.snapshot.active?.nickname, '');
});

test('突发多种礼物保持有界等待，同类等待项合并且依次完成', () => {
  const h = harness();
  h.emit('halo');
  h.emit('celebration');
  h.emit('sparkle');
  for (let index = 0; index < 100; index++) {
    h.emit(index % 2 === 0 ? 'celebration' : 'sparkle');
    const snapshot = h.motion.snapshot;
    assert.ok(snapshot.waiting.length <= 3);
    assert.equal(new Set(snapshot.waiting.map(item => item.kind)).size, snapshot.waiting.length);
  }
  assert.equal(h.motion.snapshot.active?.kind, 'halo');
  assert.equal(h.motion.snapshot.waiting.length, 2);
  assert.ok(h.motion.snapshot.coalesced > 0);
  h.step(250);
  assert.equal(h.motion.snapshot.active, null);
  assert.equal(h.motion.snapshot.waiting.length, 0);
});

test('动作比原提示更早结束时，不因残留提示而重复挥手', () => {
  const h = harness();
  h.emit('sparkle');
  h.step(Math.ceil(ROBOT_DURATIONS.sparkle / .1) + 1);
  assert.ok(h.control.snapshot.effects.some(effect => effect.kind === 'sparkle'));
  assert.equal(h.motion.snapshot.active, null);
  const processed = h.motion.snapshot.processed;
  h.step(10);
  assert.equal(h.motion.snapshot.active, null);
  assert.equal(h.motion.snapshot.processed, processed);
});

test('机器人动作忽略非法时间并限制长帧增量，点赞也不会突然跳完', () => {
  const h = harness();
  h.emit('celebration');
  h.emit('like', 20);
  const before = h.motion.snapshot;
  for (const dt of [Number.NaN, Infinity, -1, 0]) h.motion.update(dt);
  assert.deepEqual(h.motion.snapshot, before);
  h.motion.update(100);
  assert.ok(Math.abs(h.motion.snapshot.active!.elapsed - .1) < 1e-9);
  assert.ok(Math.abs(h.motion.snapshot.likeRemaining - (before.likeRemaining - .1)) < 1e-9);
});

test('重置清除当前送礼、等待动作和灯光，下一条事件可以正常触发', () => {
  const h = harness();
  h.emit('halo'); h.emit('sparkle'); h.emit('like', 20);
  h.step(2);
  h.motion.reset();
  const cleared = h.motion.snapshot;
  assert.equal(cleared.active, null);
  assert.equal(cleared.waiting.length, 0);
  assert.equal(cleared.likes, 0);
  assert.equal(cleared.likeRemaining, 0);
  assert.equal(cleared.processed, 0);
  assert.equal(cleared.coalesced, 0);
  h.control.reset(); h.control.sync('after-reset', initial());
  h.motion.observe(h.control.snapshot);
  h.control.sync('after-reset', add(initial(), 'celebration'));
  h.motion.observe(h.control.snapshot);
  assert.equal(h.motion.snapshot.active?.kind, 'celebration');
});

test('同一 epoch 联动重置后旧 revision 只建立累计基线，新礼物仍能触发', () => {
  const control = new InteractionController();
  const motion = new RobotMotion();
  const epoch = 'same-epoch';
  const baseline = initial();
  control.sync(epoch, baseline);
  motion.observe(control.snapshot);

  const beforeReset = add(baseline, 'halo', 2, '旧观众');
  control.sync(epoch, beforeReset);
  control.update(.1);
  motion.observe(control.snapshot);
  motion.update(.1);
  assert.equal(control.snapshot.effects[0]?.kind, 'halo');
  assert.equal(motion.snapshot.active?.kind, 'halo');
  assert.equal(motion.snapshot.active?.elapsed, .1);

  motion.reset();
  control.reset();
  control.sync(epoch, beforeReset);
  motion.observe(control.snapshot);
  assert.equal(control.snapshot.gifts, 2);
  assert.equal(control.snapshot.effects.length, 0);
  assert.equal(control.snapshot.notice, undefined);
  const resetState = motion.snapshot;
  assert.equal(resetState.active, null);
  assert.equal(resetState.waiting.length, 0);

  control.sync(epoch, structuredClone(beforeReset));
  motion.observe(control.snapshot);
  motion.update(.1);
  const repeatedState = motion.snapshot;
  assert.equal(repeatedState.active, null);
  assert.equal(repeatedState.processed, 0);

  control.sync(epoch, add(beforeReset, 'halo', 1, '新观众'));
  motion.observe(control.snapshot);
  assert.equal(control.snapshot.gifts, 3);
  assert.equal(motion.snapshot.active?.kind, 'halo');
  assert.equal(motion.snapshot.active?.count, 1);
  assert.equal(motion.snapshot.active?.nickname, '新观众');
  assert.equal(motion.snapshot.active?.elapsed, 0);
  assert.equal(motion.snapshot.waiting.length, 0);
});
