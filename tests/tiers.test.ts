import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePrintTask } from '../src/printing/PrintTask.ts';
import { printStyle } from '../src/printing/PrintStyle.ts';
import { isTierRules } from '../src/backend/protocol.ts';
import { PrintController } from '../src/printing/PrintController.ts';
import type { PrintTask } from '../src/printing/PrintTask.ts';

const task = { taskId: 'tier-input', userId: 'viewer', nickname: '观众', avatarUrl: '', score: 88, source: 'mock', createdAt: 1 };

test('旧任务保持普通头像，新任务只能使用四种档位', () => {
  assert.equal(validatePrintTask(task), true);
  assert.deepEqual(printStyle({}), printStyle({ tier: 1 }));
  for (const tier of [1, 2, 3, 4]) assert.equal(validatePrintTask({ ...task, tier }), true);
  for (const tier of [0, 5, -1, 1.5, NaN, '4', null]) assert.equal(validatePrintTask({ ...task, tier }), false);
});

test('随机摆件只属于第四档，未知摆件不能进入渲染器', () => {
  for (const giftId of ['fortune-cat', 'gold-ingot', 'flower', 'cake']) {
    assert.equal(validatePrintTask({ ...task, tier: 4, giftId }), true);
    assert.equal(validatePrintTask({ ...task, tier: 3, giftId }), false);
  }
  assert.equal(validatePrintTask({ ...task, tier: 4, giftId: 'unknown' }), false);
  assert.equal(validatePrintTask({ ...task, tier: 4, giftId: null }), false);
});

test('规则状态检查拒绝缺失礼物对象及错误字段类型', () => {
  const rules = { commentKeyword: '打印', tier3Gift: { id: '', name: '' }, tier4Gift: { id: '', name: '' } };
  assert.equal(isTierRules(rules), true);
  assert.equal(isTierRules({ ...rules, tier3Gift: null }), false);
  assert.equal(isTierRules({ ...rules, tier4Gift: { id: 12, name: '' } }), false);
});

test('任务经过队列到打印和完成回调时保留档位与固定摆件，外部修改不能改变已排队任务', () => {
  for (const tier of [1, 2, 3, 4] as const) {
    const input: PrintTask = { ...task, source: 'mock', tier, ...(tier === 4 ? { giftId: 'cake' as const } : {}) };
    let started: PrintTask | undefined; let completed: PrintTask | undefined;
    const controller = new PrintController({ hooks: { onTaskStart: task => { started = task; }, onTaskComplete: task => { completed = task; } } });
    assert.equal(controller.enqueue(input).accepted, true);
    input.tier = 1; input.giftId = undefined;
    for (let i = 0; i < 180; i++) controller.update(.1);
    assert.equal(started?.tier, tier); assert.equal(completed?.tier, tier);
    assert.equal(started?.giftId, tier === 4 ? 'cake' : undefined);
    assert.equal(completed?.giftId, started?.giftId);
  }
});
