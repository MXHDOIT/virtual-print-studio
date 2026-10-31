import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { InteractionController, INTERACTION_RULES } from '../src/interaction/InteractionController.ts';
import { InteractionEffects } from '../src/interaction/InteractionEffects.ts';
import { interactionFeedback } from '../src/interaction/InteractionOverlay.ts';
import { isInteractionState, type InteractionKind, type InteractionState } from '../src/backend/protocol.ts';
import { PrintController } from '../src/printing/PrintController.ts';

const initial = (): InteractionState => ({ revision: 0, likes: 0, gifts: 0, channels: {
  like: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
  sparkle: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
  halo: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
  celebration: { sequence: 0, total: 0, nickname: '', source: 'mock', count: 0 },
} });
function add(state: InteractionState, kind: InteractionKind, count: number, nickname = '测试观众') {
  const next = structuredClone(state); next.revision++; const channel = next.channels[kind];
  channel.sequence++; channel.total += count; channel.count = count; channel.nickname = nickname;
  if (kind === 'like') next.likes += count; else next.gifts += count;
  return next;
}

test('首次连接只同步累计互动，不回放历史；遗漏的合并推送按累计差值反馈', () => {
  const control = new InteractionController();
  const old = add(initial(), 'like', 200); control.sync('one', old);
  assert.equal(control.snapshot.likes, 200); assert.equal(control.snapshot.effects.length, 0);
  const next = add(add(old, 'like', 2), 'like', 5); control.sync('one', next);
  assert.equal(control.snapshot.likes, 207); assert.equal(control.snapshot.effects[0].count, 7);
  assert.equal(control.snapshot.effects[0].source, 'mock');
  control.sync('one', old);
  assert.equal(control.snapshot.likes, 207); assert.equal(control.snapshot.effects[0].count, 7);
});

test('同类互动刷新有限反馈而不堆积对象，新的事件合并数量正确', () => {
  const control = new InteractionController(); let state = initial(); control.sync('one', state);
  state = add(state, 'like', 3); control.sync('one', state);
  for (let i = 0; i < 15; i++) control.update(.1);
  assert.ok(control.snapshot.effects[0].remaining < 1);
  state = add(state, 'like', 4); control.sync('one', state);
  assert.equal(control.snapshot.effects.length, 1); assert.equal(control.snapshot.effects[0].count, 7);
  assert.equal(control.snapshot.effects[0].remaining, 2);
  for (let i = 0; i < 20; i++) control.update(.1);
  assert.equal(control.snapshot.effects.length, 0);
  assert.equal(control.snapshot.likes, 7);
});

test('同类A1与B2合并仅显示合计，不将总数归给最新昵称；单条仍显示昵称', () => {
  const control = new InteractionController(); let state = initial(); control.sync('one', state);
  state = add(state, 'like', 1, '观众A'); control.sync('one', state);
  assert.match(interactionFeedback(control.snapshot, true, true), /观众A.*×1/);
  state = add(state, 'like', 2, '观众B'); control.sync('one', state);
  const merged = interactionFeedback(control.snapshot, true, true);
  assert.match(merged, /合计×3（含多次互动/); assert.doesNotMatch(merged, /观众[AB]/);
  assert.equal(control.snapshot.notice?.nickname, '');
  for (let i = 0; i < 20; i++) control.update(.1);
  state = add(state, 'like', 2, '观众C'); control.sync('one', state);
  assert.match(interactionFeedback(control.snapshot, true, true), /观众C.*×2/);
  assert.equal(control.snapshot.notice?.merged, false);
});

test('WebSocket推送合并多次事件时，累计差值大于最新count也只显示合计', () => {
  const control = new InteractionController(); control.sync('one', initial());
  const coalesced = add(add(initial(), 'halo', 1, '观众A'), 'halo', 2, '观众B');
  control.sync('one', coalesced);
  const feedback = interactionFeedback(control.snapshot, true, true);
  assert.match(feedback, /合计×3（含多次互动/); assert.doesNotMatch(feedback, /观众[AB]/);
  assert.equal(control.snapshot.effects[0].count, 3);
});

test('打印暂停和速度不控制装饰时间，互动不改变队列或分值', () => {
  const printer = new PrintController();
  printer.enqueue({ taskId: 'one', userId: 'viewer', nickname: '观众', avatarUrl: '', source: 'mock', score: 72, createdAt: 1 });
  printer.update(.1); printer.setPaused(true); printer.setSpeed(3);
  const before = printer.snapshot;
  const control = new InteractionController(); control.sync('one', initial());
  control.sync('one', add(initial(), 'celebration', 1));
  for (let i = 0; i < 30; i++) { printer.update(.1); control.update(.1); }
  assert.deepEqual(printer.snapshot, before);
  assert.equal(control.snapshot.gifts, 1); assert.equal(control.snapshot.effects.length, 0);
});

test('重置世代清理效果并同步新基线，恢复标签页不补播长时间动画', () => {
  const control = new InteractionController(); control.sync('one', initial());
  control.sync('one', add(initial(), 'halo', 1));
  control.update(Number.NaN); control.update(-1);
  assert.equal(control.snapshot.effects[0].remaining, 1);
  control.update(100);
  assert.equal(control.snapshot.effects[0].remaining, .9);
  control.sync('two', add(initial(), 'sparkle', 5));
  assert.equal(control.snapshot.effects.length, 0); assert.equal(control.snapshot.gifts, 5);
  assert.equal(control.snapshot.notice, undefined);
  control.sync('two', add(add(initial(), 'sparkle', 5), 'sparkle', 1));
  assert.equal(control.snapshot.effects[0].count, 1);
});

test('无新互动时文字保留4秒，1秒礼物结束后显示已结束，不延长3D效果', () => {
  const control = new InteractionController(); control.sync('one', initial());
  control.sync('one', add(initial(), 'halo', 3));
  assert.match(interactionFeedback(control.snapshot, true, true), /模拟.*测试观众.*金色圆环 ×3（播放中）/);
  for (let i = 0; i < 10; i++) control.update(.1);
  assert.equal(control.snapshot.effects.length, 0);
  assert.match(interactionFeedback(control.snapshot, true, true), /金色圆环 ×3（已结束）/);
  for (let i = 0; i < 30; i++) control.update(.1);
  assert.equal(control.snapshot.notice, undefined);
  assert.match(interactionFeedback(control.snapshot, false, true), /等待后台连接/);
});

test('仙女棒无新互动时显示4秒文字致谢，不激活3D装饰', () => {
  const control = new InteractionController(); control.sync('one', initial());
  control.sync('one', add(initial(), 'sparkle', 2));
  const effects = new InteractionEffects(new THREE.Group());
  assert.match(interactionFeedback(control.snapshot, true, true), /文字致谢 ×2（显示中）/);
  for (let i = 0; i < 39; i++) {
    control.update(.1); effects.update(control.snapshot);
    assert.ok(effects.root.children.every(child => !child.visible));
    assert.ok(control.snapshot.notice);
  }
  control.update(.1); effects.update(control.snapshot);
  assert.equal(control.snapshot.effects.length, 0); assert.equal(control.snapshot.notice, undefined);
  assert.equal(control.snapshot.gifts, 2);
  effects.dispose();
});

test('后续任意新互动立即更新文字，不承诺旧致谢至少显示4秒', () => {
  const control = new InteractionController(); control.sync('one', initial());
  let state = add(initial(), 'sparkle', 1, '观众A'); control.sync('one', state);
  control.update(.1);
  state = add(state, 'like', 2, '观众B'); control.sync('one', state);
  const feedback = interactionFeedback(control.snapshot, true, true);
  assert.match(feedback, /观众B.*点赞.*×2/);
  assert.doesNotMatch(feedback, /观众A|文字致谢/);
});

test('协议拒绝畸形计数、缺失通道和错误来源', () => {
  assert.equal(isInteractionState(initial()), true);
  for (const value of [null, {}, { ...initial(), likes: -1 }, { ...initial(), gifts: Number.MAX_SAFE_INTEGER + 1 }, { ...initial(), channels: {} }]) assert.equal(isInteractionState(value), false);
  const bad = initial(); (bad.channels.like as { source: string }).source = 'unknown';
  assert.equal(isInteractionState(bad), false);
});

test('所有装饰效果复用固定3D对象、材质和粒子缓冲，释放后移出场景', () => {
  const parent = new THREE.Group(); const effects = new InteractionEffects(parent);
  const collect = () => { const objects: string[] = []; effects.root.traverse(object => {
    objects.push(object.uuid);
    if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
      objects.push(object.geometry.uuid);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) objects.push(material.uuid);
    }
  }); return objects; };
  const before = collect();
  for (let i = 0; i < 200; i++) effects.update({ likes: i, gifts: i, effects: (Object.keys(INTERACTION_RULES) as InteractionKind[]).map(kind => ({ kind, elapsed: (i % 10) / 10, remaining: .5, count: i + 1, merged: false, nickname: '观众', source: 'mock' })) });
  assert.deepEqual(collect(), before);
  effects.dispose(); assert.equal(parent.children.length, 0);
});
