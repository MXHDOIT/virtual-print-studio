import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Vector3 } from 'three';
import { RobotGiftSystem } from '../src/workshop/RobotGiftSystem';
import { GIFT_LOAD_DISTANCE, railPose, TAIL_BEHIND, TRAIN_DOCK } from '../src/workshop/trainMotion';

function withRobot(run: (robot: RobotGiftSystem, scene: Group) => void) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, fillText() {} }) }),
  } });
  const scene = new Group(), robot = new RobotGiftSystem(scene);
  try { run(robot, scene); } finally {
    robot.dispose();
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete (globalThis as unknown as { document?: Document }).document;
  }
}

test('右侧机器人双掌连续放礼，2秒时准确交接尾车而不绕到打印机后方', () => withRobot(robot => {
  const target = new Vector3(), previous = new Vector3(), left = new Vector3(), right = new Vector3();
  const leftPalm = robot.root.getObjectByName('左托掌')!;
  const rightPalm = robot.root.getObjectByName('右托掌')!;
  const base = leftPalm.parent!.parent!.parent!.parent!;
  for (let sample = 0; sample <= 2000; sample++) {
    const elapsed = sample / 1000;
    robot.applyLoadingVisit(elapsed);
    assert.equal(robot.getLoadingGiftPosition(target), target, '复用调用者向量');
    leftPalm.getWorldPosition(left); rightPalm.getWorldPosition(right);
    assert.ok(left.distanceTo(right) < .58, '双掌均在礼盒底盘宽度内');
    assert.ok(Math.abs(target.y - (left.y + right.y) / 2 - .05) < 1e-10);
    assert.ok(Math.abs(target.x - (left.x + right.x) / 2) < 1e-10);
    assert.ok(Math.abs(target.z - (left.z + right.z) / 2) < 1e-10);
    assert.equal(base.position.x, 2.57, '不向左穿过打印机');
    assert.ok(base.position.z >= -.2 - 1e-12 && base.position.z <= .48 + 1e-12, '底座始终在轨道近侧之外');
    if (sample > 0) assert.ok(target.distanceTo(previous) < .004, `托举点在 ${elapsed} 秒出现跳变`);
    previous.copy(target);
  }
  const tail = railPose(GIFT_LOAD_DISTANCE - TAIL_BEHIND);
  assert.ok(target.distanceTo(new Vector3(tail.x, TRAIN_DOCK.y, tail.z)) < 1e-10,
    '2秒时礼盒底面必须精确落到尾车中心');
  robot.applyLoadingVisit(2);
  assert.ok(robot.getLoadingGiftPosition(target).distanceTo(previous) < 1e-10, '暂停不会改变托举点');
  for (let i = 2001; i <= 2600; i++) {
    robot.applyLoadingVisit(i / 1000); robot.getLoadingGiftPosition(target);
    assert.ok(target.distanceTo(previous) < .008, '收手过程连续'); previous.copy(target);
  }
  assert.equal(base.position.z, -.2); assert.equal(base.rotation.y, -.12);
  assert.equal(leftPalm.parent!.scale.y, 1); assert.equal(rightPalm.parent!.scale.y, 1);
}));

test('装礼托举点沿用世界坐标，reset还原伸缩前臂', () => withRobot((robot, scene) => {
  const actual = new Vector3(), expected = new Vector3();
  robot.applyLoadingVisit(2); robot.getLoadingGiftPosition(expected);
  scene.position.set(1, 2, 3); robot.getLoadingGiftPosition(actual);
  assert.ok(actual.distanceTo(expected.add(new Vector3(1, 2, 3))) < 1e-10);
  robot.applyLoadingVisit(2); robot.getLoadingGiftPosition(actual);
  assert.ok(actual.distanceTo(expected) < 1e-10, '场景变换不改变尾车交接位置');
  robot.reset();
  for (const name of ['左托掌', '右托掌']) assert.equal(robot.root.getObjectByName(name)!.parent!.scale.y, 1);
}));
