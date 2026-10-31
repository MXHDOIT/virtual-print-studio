import test from 'node:test';
import assert from 'node:assert/strict';
import { StationGate } from '../src/workshop/StationGate';

test('列车未靠站时不开始下一张，靠站后释放准备任务', async () => {
  const gate = new StationGate();
  let started = false;
  const pending = gate.wait(false).then(ready => { started = ready; });
  gate.update(false); await Promise.resolve();
  assert.equal(started, false);
  gate.update(true); await pending;
  assert.equal(started, true); assert.equal(gate.waiting, false);
});

test('重置取消旧等待，下一单只能由新的列车状态放行', async () => {
  const gate = new StationGate();
  const previous = gate.wait(false); gate.reset();
  assert.equal(await previous, false);
  const current = gate.wait(false); gate.update(true);
  assert.equal(await current, true);
});

test('站台等待只保留一个Promise，待机时立即准备', async () => {
  const gate = new StationGate();
  assert.equal(gate.wait(false), gate.wait(false));
  gate.reset(); assert.equal(await gate.wait(true), true);
});
