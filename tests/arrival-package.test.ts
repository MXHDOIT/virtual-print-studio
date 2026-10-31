import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, Group, Mesh, Vector3 } from 'three';
import { ArrivalGift, GIFT_ROOF_LIFT_SECONDS, GIFT_ROOF_TOTAL_SECONDS } from '../src/workshop/ArrivalGift';
import { GiftPackage } from '../src/workshop/GiftPackage';
import { ARRIVAL_GIFTS } from '../src/workshop/GiftProp';
import { ARRIVAL_GIFT_IDS, type PrintTask } from '../src/printing/PrintTask';

const task = (id: string, giftId?: PrintTask['giftId']): PrintTask => ({ taskId: id, userId: 'viewer', nickname: '小满',
  avatarUrl: '', source: 'mock', createdAt: 0, score: 88, tier: 4, giftId });
const advance = (gift: ArrivalGift, seconds: number, paused = false) => {
  for (let i = 0; i < Math.round(seconds * 100); i++) gift.update(.01, paused);
};

test('四种内容均以同一不透明礼盒运输，封闭包装可通过0.80米屋顶孔', () => {
  const parent = new Group();
  const packageProp = new GiftPackage(parent);
  packageProp.root.visible = true;
  const size = new Box3().setFromObject(packageProp.root).getSize(new Vector3());
  assert.ok(size.x <= .76 && size.z <= .76, `closed footprint ${size.x} × ${size.z}`);
  packageProp.root.traverse(object => {
    if (object instanceof Mesh) {
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        assert.equal(material.transparent, false); assert.equal(material.opacity, 1);
      }
    }
  });
  packageProp.dispose();

  const gift = new ArrivalGift(parent);
  const visibleNames = () => {
    const names: string[] = [];
    gift.root.traverseVisible(object => names.push(object.name));
    return names;
  };
  let initial: string[] | undefined;
  for (const id of ARRIVAL_GIFT_IDS) {
    gift.prepare(task(`boxed-${id}`, id)); gift.positionCargo(1, .24, 2);
    const d = gift.diagnostics();
    assert.equal(d.phase, 'cargo'); assert.equal(d.packageVisible, true);
    assert.equal(d.contentVisible, false); assert.equal(d.presentation, null);
    assert.equal(gift.completed, false);
    const names = visibleNames();
    if (initial) assert.deepEqual(names, initial); else initial = names;
    for (const { name } of Object.values(ARRIVAL_GIFTS)) assert.equal(names.includes(name), false);
  }
  gift.dispose(); assert.equal(parent.children.length, 0);
});

test('先收到站内货物才能升顶，闭盒上升无文案，开盖与内容文案同帧开始', () => {
  const gift = new ArrivalGift(new Group(), { x: -3.2, y: 2.70, z: 2.95 });
  gift.prepare(task('roof', 'fortune-cat')); gift.positionCargo(-3.2, .24, 2.95);
  assert.equal(gift.startRoofPresentation(), false);
  assert.equal(gift.receiveAtStation(), true); assert.equal(gift.receiveAtStation(), false);
  gift.positionCargo(50, 50, 50);
  assert.equal(gift.diagnostics().packageVisible, false);
  assert.equal(gift.startRoofPresentation(), true); assert.equal(gift.startRoofPresentation(), false);
  advance(gift, GIFT_ROOF_LIFT_SECONDS - .01);
  assert.equal(gift.diagnostics().phase, 'rising'); assert.equal(gift.diagnostics().contentVisible, false);
  assert.equal(gift.presentation, null); assert.equal(gift.completed, false);
  gift.update(.01, false);
  const opening = gift.diagnostics();
  assert.equal(opening.phase, 'opening'); assert.equal(opening.contentVisible, true);
  assert.deepEqual(opening.position, { x: -3.2, y: 2.70, z: 2.95 });
  assert.equal(opening.presentation?.taskId, 'roof'); assert.equal(opening.presentation?.nickname, '小满');
  assert.equal(opening.presentation?.name, '招财猫'); assert.equal(opening.presentation?.blessing, ARRIVAL_GIFTS['fortune-cat'].blessing);
  assert.ok(Math.abs(opening.presentation!.remaining - 6) < 1e-9);
  advance(gift, .9);
  assert.equal(gift.diagnostics().phase, 'displaying');
  assert.equal(gift.root.getObjectByName('四种到站摆件')?.scale.x, 1.18);
  gift.dispose();
});

test('展示和暂停使用同一计时，6秒结束礼物礼盒文案一起消失，不留桌面摆件', () => {
  const gift = new ArrivalGift(new Group()); gift.prepare(task('timing', 'gold-ingot'));
  gift.receiveAtStation(); gift.startRoofPresentation(); advance(gift, 2);
  const before = structuredClone(gift.diagnostics());
  advance(gift, 10, true);
  for (const invalid of [NaN, Infinity, -1, 0]) gift.update(invalid, false);
  assert.deepEqual(gift.diagnostics(), before);
  gift.update(30, false);
  assert.ok(Math.abs(gift.diagnostics().elapsed - before.elapsed - .1) < 1e-9, 'long frames stay bounded');
  while (gift.diagnostics().elapsed < GIFT_ROOF_TOTAL_SECONDS - .1) {
    gift.update(.01, false);
    const d = gift.diagnostics();
    assert.equal(d.contentVisible, d.presentation !== null);
  }
  gift.update(.1, false);
  const complete = gift.diagnostics();
  assert.equal(complete.completed, true); assert.equal(complete.phase, 'complete');
  assert.equal(complete.packageVisible, false); assert.equal(complete.contentVisible, false);
  assert.equal(complete.presentation, null); assert.equal(complete.displayedGiftId, null);
  assert.equal(gift.startRoofPresentation(), false);
  advance(gift, 10); assert.deepEqual(gift.diagnostics(), complete);
  gift.dispose();
});

test('reset取消升降和显示，重复任务稳定选择，连续呈现复用有界资源', () => {
  const parent = new Group(), gift = new ArrivalGift(parent);
  const resources = () => {
    const geometries = new Set(), materials = new Set(); let meshes = 0;
    parent.traverse(object => {
      if (object instanceof Mesh) { meshes++; geometries.add(object.geometry); for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material); }
    });
    return [meshes, geometries.size, materials.size];
  };
  const baseline = resources();
  gift.prepare(task('stable')); const selected = gift.giftId;
  gift.receiveAtStation(); gift.startRoofPresentation(); advance(gift, .7); gift.reset(); advance(gift, 10);
  assert.equal(gift.diagnostics().phase, 'idle'); assert.equal(gift.diagnostics().packageVisible, false); assert.equal(gift.presentation, null);
  gift.prepare(task('stable')); assert.equal(gift.giftId, selected);
  for (let i = 0; i < 12; i++) {
    gift.prepare(task(`repeated-${i}`, ARRIVAL_GIFT_IDS[i % 4]));
    gift.positionCargo(0, 0, 0); gift.receiveAtStation(); gift.startRoofPresentation();
    advance(gift, GIFT_ROOF_TOTAL_SECONDS);
    assert.equal(gift.completed, true); assert.equal(gift.diagnostics().displayedGiftId, null);
    assert.deepEqual(resources(), baseline);
  }
  gift.prepare(task('cancel-visible', 'cake')); gift.receiveAtStation(); gift.startRoofPresentation(); advance(gift, 3);
  assert.ok(gift.presentation); gift.prepare({ ...task('ordinary'), tier: 1, giftId: undefined });
  assert.equal(gift.completed, true); assert.equal(gift.presentation, null); assert.equal(gift.diagnostics().contentVisible, false);
  gift.dispose(); gift.dispose(); assert.equal(parent.children.length, 0);
});
