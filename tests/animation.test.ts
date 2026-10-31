import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, BoxGeometry, Mesh, Vector3 } from 'three';
import { BED_Y, CARD_WIDTH, CROWN_BUILD_HEIGHT, CROWN_GRIP_HEIGHT, STATUS_SCREEN_X, STANDEE_SCALE, GRIP_HEIGHT, SCAN_START, SCAN_END, transferPosition, transferGripOpening, armGripPosition, ARM_PARKING_POINT, ARM_UPPER_LENGTH, ARM_LOWER_LENGTH, TRANSFER_PHASES } from '../src/scene/PrinterModel';
import { scanPosition, homeHeight, SCAN_PASSES } from '../src/animation/PrintHeadAnimator';
import { LARGE_AVATAR_SCALE } from '../src/printing/PrintStyle';

const sizes = [{ label: '普通头像', scale: 1 }, { label: '大头像', scale: LARGE_AVATAR_SCALE }];

test('搬运从打印平台连续移到传送带，各段连接处不跳跃', () => {
  assert.deepEqual(transferPosition(0), { x: 0, y: BED_Y, z: 0 });
  assert.deepEqual(transferPosition(1), { x: -2, y: 0.34, z: 3.35 });
  for (const boundary of Object.values(TRANSFER_PHASES)) {
    const before = transferPosition(boundary - 1e-7);
    const after = transferPosition(boundary + 1e-7);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) < 1e-6,
      `搬运在进度 ${boundary} 处不连续`);
  }
});

for (const { label, scale } of sizes) test(`${label}搬运全程避开统计屏，包含原斜向轨迹在 0.515 处的穿模回归`, () => {
  // Include the tilted screen, beveled base and the wider lower foot added to the standee.
  const screen = new Mesh(new BoxGeometry(1.3, 0.87, 0.11));
  screen.position.set(STATUS_SCREEN_X, 1.18, 1.02); screen.rotation.x = -0.07;
  screen.updateMatrixWorld(true);
  const screenBounds = new Box3().setFromObject(screen);
  const baseBounds = new Box3();
  for (let sample = 0; sample <= 1000; sample++) {
    const progress = sample / 1000;
    const position = transferPosition(progress);
    baseBounds.min.set(position.x - Math.max(CARD_WIDTH / 2 + 0.008, 0.86) * STANDEE_SCALE * scale, position.y - 0.008 * STANDEE_SCALE * scale, position.z - 0.33 * STANDEE_SCALE * scale);
    baseBounds.max.set(position.x + Math.max(CARD_WIDTH / 2 + 0.008, 0.86) * STANDEE_SCALE * scale, position.y + 0.468 * STANDEE_SCALE * scale, position.z + 0.48 * STANDEE_SCALE * scale);
    assert.equal(baseBounds.intersectsBox(screenBounds), false, `底座在进度 ${progress} 与统计屏碰撞`);
  }
  screen.geometry.dispose();
});

for (const { label, scale } of sizes) test(`${label}共享搬运抓点全程在两节机械臂的可达范围内`, () => {
  const shoulder = new Vector3(-3.1, 0.63, 1.9);
  const grip = new Vector3();
  for (let sample = 0; sample <= 1000; sample++) {
    const position = transferPosition(sample / 1000);
    grip.set(position.x, position.y + GRIP_HEIGHT * scale, position.z);
    const distance = grip.distanceTo(shoulder);
    assert.ok(distance < ARM_UPPER_LENGTH + ARM_LOWER_LENGTH - 0.001, `进度 ${sample / 1000} 超出机械臂最大伸展距离`);
    assert.ok(distance > Math.abs(ARM_UPPER_LENGTH - ARM_LOWER_LENGTH), `进度 ${sample / 1000} 小于机械臂最小伸展距离`);
  }
});


for (const { label, scale } of sizes) test(`${label}夹爪先夹紧后抬升，落稳后才释放且抓点始终对齐`, () => {
  const stage = TRANSFER_PHASES;
  assert.equal(transferGripOpening(0, scale), 0.17 * scale);
  assert.ok(transferGripOpening(stage.approached + 0.01, scale) > transferGripOpening(stage.clamped, scale));
  for (let sample = 0; sample <= 1000; sample++) {
    const p = sample / 1000;
    const base = transferPosition(p);
    if (p > stage.liftStart && p < stage.landed) assert.equal(transferGripOpening(p, scale), 0.055 * scale);
    if (p >= stage.landed) assert.deepEqual(base, { x: -2, y: 0.34, z: 3.35 });
    if (p >= stage.approached && p <= stage.settled) {
      const grip = armGripPosition(p, scale);
      assert.ok(Math.abs(grip.x - base.x) < 1e-10);
      assert.ok(Math.abs(grip.y - (base.y + GRIP_HEIGHT * scale)) < 1e-10);
      assert.ok(Math.abs(grip.z - base.z) < 1e-10);
    }
  }
  assert.equal(transferGripOpening(stage.settled, scale), 0.055 * scale);
  assert.equal(transferGripOpening(1, scale), 0.17 * scale);
  for (let sample = 0; sample <= 1000; sample++) {
    const p = sample / 1000;
    assert.ok(Math.abs(transferGripOpening(p, scale) - transferGripOpening(p) * scale) < 1e-10);
  }
});

for (const { label, scale } of sizes) test(`${label}卸载后先向上退出夹持区，再回到较低停车位，过程连续且可达`, () => {
  const shoulder = new Vector3(-3.1, 0.63, 1.9);
  const grip = new Vector3();
  const start = armGripPosition(1, scale);
  const retract = armGripPosition(1.1, scale);
  assert.equal(retract.x, start.x); assert.equal(retract.z, start.z); assert.ok(retract.y > start.y);
  assert.ok(Math.abs(armGripPosition(1.22, scale).y - start.y - 0.26) < 1e-10);
  assert.deepEqual(armGripPosition(-1, scale), ARM_PARKING_POINT);
  assert.deepEqual(armGripPosition(2, scale), ARM_PARKING_POINT);
  for (let sample = 0; sample <= 2000; sample++) {
    const p = sample / 1000;
    const target = armGripPosition(p, scale);
    grip.set(target.x, target.y, target.z);
    assert.ok(grip.distanceTo(shoulder) < ARM_UPPER_LENGTH + ARM_LOWER_LENGTH - 0.001, `机械臂在${p}不可达`);
    assert.ok(grip.distanceTo(shoulder) > Math.abs(ARM_UPPER_LENGTH - ARM_LOWER_LENGTH), `机械臂在${p}小于最小伸展距离`);
  }
  for (const boundary of [0, TRANSFER_PHASES.approached, 1, 1.22, 2]) {
    const before = armGripPosition(boundary - 1e-7, scale), after = armGripPosition(boundary + 1e-7, scale);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) < 1e-6);
  }
});

test('转运曲线中段保持移动，不在避让屏幕后突然停住转向', () => {
  const center = (TRANSFER_PHASES.raised + TRANSFER_PHASES.traversed) / 2;
  const before = transferPosition(center - 0.001), after = transferPosition(center + 0.001);
  assert.ok(after.z > before.z && after.x < before.x);
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) > 0.005);
});

test('打印扫描和夹持点跟随立牌统一缩放', () => {
  assert.equal(STANDEE_SCALE, 0.85);
  assert.equal(scanPosition(0).x, -CARD_WIDTH * STANDEE_SCALE / 2);
  assert.equal(scanPosition(1 / SCAN_PASSES).x, CARD_WIDTH * STANDEE_SCALE / 2);
  assert.equal(scanPosition(1).y, SCAN_END);
  assert.equal(SCAN_END, BED_Y + 1.85 * STANDEE_SCALE);
  assert.equal(armGripPosition(TRANSFER_PHASES.clamped).y, BED_Y + 1.8 * STANDEE_SCALE);
  assert.equal(armGripPosition(1).y, 0.34 + 1.8 * STANDEE_SCALE);
});

test('省略尺寸参数保留普通头像的打印扫描和机械臂动作', () => {
  for (let sample = 0; sample <= 1000; sample++) {
    const p = sample / 1000;
    assert.deepEqual(scanPosition(p), scanPosition(p, 1));
    for (const progress of [p, p + 1]) {
      assert.deepEqual(armGripPosition(progress), armGripPosition(progress, 1));
      assert.equal(transferGripOpening(progress), transferGripOpening(progress, 1));
    }
  }
  assert.deepEqual(armGripPosition(-1), armGripPosition(-1, 1));
  assert.equal(transferGripOpening(-1), transferGripOpening(-1, 1));
});

for (const { label, scale } of sizes) test(`${label}每次横向扫描覆盖立牌宽度，垂直扫描从平台高度缩放`, () => {
  const halfWidth = CARD_WIDTH * STANDEE_SCALE * scale / 2;
  const startHeight = BED_Y + (SCAN_START - BED_Y) * scale;
  const endHeight = BED_Y + (SCAN_END - BED_Y) * scale;
  assert.equal(scanPosition(0, scale).y, startHeight);
  assert.equal(scanPosition(1, scale).y, endHeight);
  for (let row = 0; row < SCAN_PASSES; row++) {
    const edge = scanPosition(row / SCAN_PASSES, scale);
    assert.ok(Math.abs(edge.x - (row % 2 === 0 ? -halfWidth : halfWidth)) < 1e-10);
    assert.ok(Math.abs(scanPosition((row + 0.5) / SCAN_PASSES, scale).x) < 1e-10);
  }
  let previousHeight = startHeight;
  for (let sample = 0; sample <= 1000; sample++) {
    const p = sample / 1000;
    const position = scanPosition(p, scale);
    assert.ok(Math.abs(position.x) <= halfWidth + 1e-10);
    assert.ok(position.y >= previousHeight && position.y <= endHeight);
    assert.ok(Math.abs(position.y - (startHeight + (endHeight - startHeight) * p)) < 1e-10);
    previousHeight = position.y;
  }
});

for (const { label, scale } of sizes) test(`${label}皇冠打印到尖顶，夹爪贴合皇冠厚度且转运与归位全程可达`, () => {
  const top = BED_Y + CROWN_BUILD_HEIGHT * STANDEE_SCALE * scale;
  assert.ok(Math.abs(scanPosition(1, scale, true).y - top) < 1e-10);
  assert.ok(homeHeight(scale, true) >= top + .28 - 1e-10);
  assert.ok(homeHeight(scale, true) <= 3.9, '归位不超出实际导轨上限');
  const shoulder = new Vector3(-3.1, .63, 1.9), target = new Vector3();
  for (let sample = 0; sample <= 2000; sample++) {
    const progress = sample / 1000;
    const grip = armGripPosition(progress, scale, true);
    const distance = target.set(grip.x, grip.y, grip.z).distanceTo(shoulder);
    assert.ok(distance < ARM_UPPER_LENGTH + ARM_LOWER_LENGTH - .001, `皇冠在 ${progress} 不可达`);
    assert.ok(distance > Math.abs(ARM_UPPER_LENGTH - ARM_LOWER_LENGTH));
    if (progress >= TRANSFER_PHASES.clamped && progress <= TRANSFER_PHASES.settled) {
      const base = transferPosition(progress);
      assert.ok(Math.abs(grip.y - base.y - CROWN_GRIP_HEIGHT * scale) < 1e-10);
      assert.ok(Math.abs(grip.z - base.z - .07 * STANDEE_SCALE * scale) < 1e-10);
      const rubberGap = 2 * (transferGripOpening(progress, scale, true) - .029);
      assert.ok(Math.abs(rubberGap - .09 * STANDEE_SCALE * scale) < 1e-10);
    }
  }
  for (const boundary of [0, TRANSFER_PHASES.approached, 1, 1.22, 2]) {
    const before = armGripPosition(boundary - 1e-7, scale, true), after = armGripPosition(boundary + 1e-7, scale, true);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) < 1e-6);
  }
});
