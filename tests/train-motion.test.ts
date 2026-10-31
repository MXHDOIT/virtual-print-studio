import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, Group, InstancedMesh, Mesh, Vector3 } from 'three';
import { TrainSystem } from '../src/workshop/TrainSystem';
import type { PrintTask } from '../src/printing/PrintTask';
import { advanceTripTime, ENGINE_AHEAD, FRONT_STOP_DISTANCE, FRONT_SHOWCASE_END, GIFT_LOAD_DISTANCE, GIFT_LOAD_START, GIFT_LOAD_END, GIFT_LOADING_SECONDS, GIFT_RECEIVE_DISTANCE, GIFT_TRIP_SECONDS, railPose, STATION, STATION_ENTRY_START, STATION_ENTRY_END, STATION_OPEN_START, STATION_ROOF, STATION_STOP_DISTANCE, TAIL_BEHIND, TAIL_COUPLING_SECONDS, TAIL_PARK_DISTANCE, tailLoadingDistance, TRACK, TRACK_LENGTH, TRAIN_DOCK, TRAIN_TRIP_SECONDS, tripPose, UNLOAD_DISTANCE } from '../src/workshop/trainMotion';

function withCanvas(run: () => void) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, strokeRect() {}, fillText() {} }) }) } });
  try { run(); } finally { if (previous) Object.defineProperty(globalThis, 'document', previous); else delete (globalThis as unknown as { document?: Document }).document; }
}
const task = (tier: PrintTask['tier'] = 4, taskId = 'gift-1', giftId?: PrintTask['giftId']): PrintTask => ({ taskId, userId: 'u1', nickname: '小满', avatarUrl: '', score: 96, source: 'mock', createdAt: 0, tier, giftId });
const advance = (train: TrainSystem, seconds: number, paused = false) => { for (let i = 0; i < Math.round(seconds * 100); i++) train.update(.01, paused); };
const begin = (train: TrainSystem, tier: PrintTask['tier'] = 4, release: () => void = () => {}) => { train.prepare(task(tier)); train.load(new Group(), release); if (tier === 4) advance(train, TAIL_COUPLING_SECONDS); train.depart(); };

test('装车点与机械臂缩放落点一致，环线位置与切向闭合', () => {
  const dock = railPose(0); assert.ok(Math.abs(dock.x + 2 * .72) < 1e-10); assert.ok(Math.abs(dock.z - (3.35 * .72 - 1.1)) < 1e-10);
  assert.ok(Math.abs(TRAIN_DOCK.y - .34 * .72) < 1e-10);
  for (let i = -250; i <= 250; i++) {
    const d = i / 250 * TRACK_LENGTH, a = railPose(d), b = railPose(d + TRACK_LENGTH);
    for (const key of ['x', 'z', 'tangentX', 'tangentZ'] as const) assert.ok(Math.abs(a[key] - b[key]) < 1e-10);
    assert.ok(Math.abs(Math.hypot(a.tangentX, a.tangentZ) - 1) < 1e-10);
    assert.ok(a.x >= TRACK.left - 1e-10 && a.x <= TRACK.right + 1e-10);
  }
});

test('大立牌保持正面时与机车及尾车分离，门口停止位置车头不触门', () => {
  for (let i = 0; i < 2000; i++) {
    const d = i / 2000 * TRACK_LENGTH, card = { ...railPose(d), tangentX: 1, tangentZ: 0 };
    for (const [offset, length, width] of [[ENGINE_AHEAD, .92, .44], [-TAIL_BEHIND, .74, .44]]) {
      const other = railPose(d + offset);
      const axes = [[card.tangentX, card.tangentZ], [-card.tangentZ, card.tangentX], [other.tangentX, other.tangentZ], [-other.tangentZ, other.tangentX]];
      assert.ok(axes.some(([x, z]) => {
        const radius = (p: typeof card, l: number, w: number) => l * Math.abs(p.tangentX * x + p.tangentZ * z) + w * Math.abs(-p.tangentZ * x + p.tangentX * z);
        return Math.abs((card.x - other.x) * x + (card.z - other.z) * z) > radius(card, .843, .398) + radius(other, length, width);
      }));
    }
  }
  const engine = railPose(STATION_STOP_DISTANCE + ENGINE_AHEAD);
  assert.ok(engine.z - .92 * Math.abs(engine.tangentZ) - .44 * Math.abs(engine.tangentX) > STATION.front + .08);
  assert.ok(STATION.clearHeight > 2.346163 + .1); assert.ok(STATION.clearWidth > 1.684224 + .05);
});

test('门口短开门后立即加速进站，所有阶段位置连续', () => {
  assert.equal(tripPose(4.5).phase, 'showcase'); assert.equal(tripPose(FRONT_SHOWCASE_END - .001).distance, FRONT_STOP_DISTANCE);
  assert.equal(tripPose(FRONT_SHOWCASE_END).phase, 'approaching'); assert.equal(tripPose(STATION_OPEN_START).phase, 'opening');
  assert.ok(STATION_ENTRY_START - STATION_OPEN_START <= .33);
  assert.equal(tripPose(STATION_ENTRY_START - 1e-5).distance, STATION_STOP_DISTANCE);
  assert.equal(tripPose(STATION_ENTRY_START).phase, 'entering');
  assert.ok(tripPose(STATION_ENTRY_START + .2).distance - STATION_STOP_DISTANCE > .2, '开门后 .2 秒已明显移动，不再缓慢蠕动');
  for (const gift of [false, true]) {
    const offset = gift ? GIFT_LOADING_SECONDS : 0;
    const boundaries = [4.5, FRONT_SHOWCASE_END, STATION_OPEN_START, STATION_ENTRY_START, STATION_ENTRY_END].map(t => t + offset);
    if (gift) boundaries.push(GIFT_LOAD_START, GIFT_LOAD_END, GIFT_TRIP_SECONDS);
    for (const boundary of boundaries) assert.ok(Math.abs(tripPose(boundary - 1e-6, undefined, gift).distance - tripPose(boundary + 1e-6, undefined, gift).distance) < 1e-5);
  }
  assert.equal(tripPose(GIFT_TRIP_SECONDS, undefined, true).distance, TRACK_LENGTH);
  assert.equal(tailLoadingDistance(0), TAIL_PARK_DISTANCE); assert.equal(tailLoadingDistance(TAIL_COUPLING_SECONDS), -TAIL_BEHIND);
  assert.ok(Math.abs(railPose(GIFT_RECEIVE_DISTANCE - TAIL_BEHIND).z - STATION.z) < 1e-10);
});

test('暂停与无效时间不推进，恢复标签页不追赶长帧', () => {
  assert.equal(advanceTripTime(2, 1, true), 2);
  for (const invalid of [NaN, Infinity, -1, 0]) assert.equal(advanceTripTime(2, invalid, false), 2);
  assert.equal(advanceTripTime(2, 5, false), 2.1);
});

test('第四档空尾车挂接后出发，到机器人面前停稳才装礼，暂停冻结', () => withCanvas(() => {
  const train = new TrainSystem(new Group()); train.prepare(task());
  advance(train, 12);
  assert.equal(train.giftLoadingElapsed, -1); assert.equal(train.diagnostics().gift.packageVisible, false);
  assert.equal(train.load(new Group(), () => {}), true); train.depart();
  advance(train, GIFT_LOAD_START - .02);
  train.carryLoadingGift(new Vector3(2.57, .5, 1));
  assert.equal(train.diagnostics().gift.packageVisible, false, '到机器人之前不能凭空装礼');
  advance(train, .12);
  assert.equal(train.phase, 'gift-loading'); assert.equal(train.diagnostics().distance, GIFT_LOAD_DISTANCE);
  assert.ok(train.giftLoadingElapsed > 0);
  const palm = new Vector3(2.57, .6, 1.0); train.carryLoadingGift(palm);
  assert.deepEqual(train.diagnostics().gift.position, { x: palm.x, y: palm.y, z: palm.z });
  assert.equal(train.diagnostics().gift.contentVisible, false);
  const before = train.diagnostics(); advance(train, 3, true); assert.deepEqual(train.diagnostics(), before);
  advance(train, 1.93); const onWagon = train.diagnostics();
  const tail = railPose(GIFT_LOAD_DISTANCE - TAIL_BEHIND);
  assert.equal(onWagon.distance, GIFT_LOAD_DISTANCE);
  assert.deepEqual(onWagon.gift.position, { x: tail.x, y: TRAIN_DOCK.y, z: tail.z });
  advance(train, .7); assert.equal(train.phase, 'travelling'); assert.ok(train.diagnostics().distance > GIFT_LOAD_DISTANCE);
  assert.equal(train.diagnostics().frontDoor, 0); train.dispose();
}));

test('所有档位到门口才快速开门，头像始终朝前且暂停不动', () => withCanvas(() => {
  for (const tier of [1, 4] as const) {
    const train = new TrainSystem(new Group()); const card = new Group();
    train.prepare(task(tier)); train.load(card, () => {}); if (tier === 4) advance(train, TAIL_COUPLING_SECONDS); train.depart();
    const offset = tier === 4 ? GIFT_LOADING_SECONDS : 0;
    for (let i = 0; i < Math.round((STATION_OPEN_START + offset - .05) * 100); i++) {
      train.update(.01, false); assert.equal(train.diagnostics().entry.cargoYaw, 0);
    }
    assert.equal(train.diagnostics().frontDoor, 0); assert.equal(train.diagnostics().entry.arrived, false);
    advance(train, .15); const before = train.diagnostics();
    assert.equal(before.phase, 'opening'); assert.equal(before.distance, STATION_STOP_DISTANCE); assert.ok(before.frontDoor > 0 && before.frontDoor < 1);
    advance(train, 2, true); assert.deepEqual(train.diagnostics(), before);
    advance(train, .42); assert.equal(train.phase, 'entering'); assert.equal(train.diagnostics().frontDoor, 1); assert.ok(train.diagnostics().distance > STATION_STOP_DISTANCE);
    assert.equal(train.diagnostics().entry.cargoYaw, 0);
    advance(train, .8); assert.equal(train.diagnostics().entry.cargoYaw, 0); train.dispose();
  }
}));

test('头像与礼盒过门进站，关门才升顶，全部展示消失后才归站放行', () => withCanvas(() => {
  const train = new TrainSystem(new Group()); let released = 0; begin(train, 4, () => released++);
  advance(train, 6); assert.equal(train.diagnostics().entry.avatarReceived, false); assert.equal(train.diagnostics().entry.giftReceived, false); assert.equal(train.presentation, null);
  let sawAvatar = false, sawGift = false, sawClosed = false, sawPresentation = false;
  for (let i = 0; i < 1600 && !train.docked; i++) {
    train.update(.01, false); const d = train.diagnostics();
    if (d.entry.avatarReceived) { sawAvatar = true; assert.ok(d.distance >= UNLOAD_DISTANCE); }
    if (d.entry.giftReceived) { sawGift = true; assert.ok(d.distance >= GIFT_RECEIVE_DISTANCE - 1e-8); }
    if (d.roof.started) { sawClosed = true; assert.equal(d.frontDoor, 0); assert.equal(d.backDoor, 0); assert.equal(d.tailVisible, false); }
    if (d.gift.presentation && !sawPresentation) {
      sawPresentation = true; const remaining = d.gift.presentation.remaining;
      advance(train, 2, true); assert.equal(train.diagnostics().gift.presentation?.remaining, remaining); assert.equal(train.docked, false);
    }
  }
  assert.ok(sawAvatar && sawGift && sawClosed && sawPresentation);
  assert.equal(released, 1); assert.equal(train.docked, true); assert.equal(train.diagnostics().completedTrips, 1);
  assert.equal(train.diagnostics().gift.phase, 'complete'); assert.equal(train.diagnostics().gift.packageVisible, false); assert.equal(train.diagnostics().gift.contentVisible, false); assert.equal(train.presentation, null); train.dispose();
}));

test('装车保留世界尺寸，连续运行资源有界，reset和dispose幂等', () => withCanvas(() => {
  const scene = new Group(), printer = new Group(); printer.scale.setScalar(.72); printer.position.z = -1.1; scene.add(printer);
  const train = new TrainSystem(scene), card = new Group(); card.scale.setScalar(.85); card.position.set(-2, .34, 3.35); printer.add(card);
  let released = 0; train.load(card, () => released++);
  assert.ok(Math.abs(card.getWorldScale(new Vector3()).x - .612) < 1e-10); assert.ok(card.getWorldPosition(new Vector3()).distanceTo(new Vector3(TRAIN_DOCK.x, TRAIN_DOCK.y, TRAIN_DOCK.z)) < 1e-10);
  train.reset(); assert.equal(released, 1);
  const count = () => { const geometry = new Set(), material = new Set(); let meshes = 0; train.root.traverse(object => { if (object instanceof Mesh) { meshes++; geometry.add(object.geometry); material.add(object.material); } }); return [meshes, geometry.size, material.size]; };
  const baseline = count();
  for (let i = 0; i < 4; i++) { begin(train, 4, () => released++); advance(train, 22); assert.equal(train.docked, true); assert.deepEqual(count(), baseline); }
  train.prepare(task(4)); train.load(new Group(), () => released++); advance(train, 6.5); train.reset(); train.reset();
  assert.equal(released, 6); assert.equal(train.presentation, null); assert.equal(train.diagnostics().tailVisible, false); assert.equal(train.diagnostics().frontDoor, 0); assert.equal(train.diagnostics().backDoor, 0);
  const disposed: number[] = []; train.root.traverse(object => { if (object instanceof InstancedMesh) { const index = disposed.push(0) - 1; object.addEventListener('dispose', () => disposed[index]++); } });
  train.dispose(); train.dispose(); assert.ok(disposed.every(n => n === 1)); assert.equal(train.root.parent, null);
}));

test('站顶有实际升降孔，没有实心屋顶阻挡礼盒', () => withCanvas(() => {
  const train = new TrainSystem(new Group()), station = train.root.getObjectByName('门控到站车站'); assert.ok(station);
  station.updateWorldMatrix(true, true);
  const opening = new Box3(new Vector3(STATION_ROOF.x - .38, 2.59, STATION_ROOF.z - .38), new Vector3(STATION_ROOF.x + .38, 2.72, STATION_ROOF.z + .38));
  station.traverse(object => { if (object instanceof Mesh && !(object instanceof InstancedMesh)) { const bounds = new Box3().setFromObject(object); if (bounds.max.y >= 2.59 && bounds.min.y <= 2.72) assert.equal(bounds.intersectsBox(opening), false); } });
  train.dispose();
}));
