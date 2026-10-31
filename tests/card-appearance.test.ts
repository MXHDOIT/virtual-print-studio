import assert from 'node:assert/strict';
import test from 'node:test';
import { Box3, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Texture, Vector3 } from 'three';
import { CardAnimator, type CardDelivery } from '../src/animation/CardAnimator';
import { BED_Y, CROWN_BUILD_HEIGHT, STANDEE_SCALE, transferPosition, type PrinterModel } from '../src/scene/PrinterModel';
import { railPose, TRAIN_DOCK, UNLOAD_DISTANCE } from '../src/workshop/trainMotion';
import { scanPosition, HOME_X, homeHeight } from '../src/animation/PrintHeadAnimator';
import { LARGE_AVATAR_SCALE } from '../src/printing/PrintStyle';
import type { PrintTask } from '../src/printing/PrintTask';

function withCanvas<T>(run: () => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const context = { fillRect() {}, strokeRect() {}, fillText() {}, save() {}, restore() {}, beginPath() {}, arc() {}, clip() {}, stroke() {}, measureText: (text: string) => ({ width: text.length * 20 }) };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ width: 0, height: 0, getContext: () => context }) } });
  return run().finally(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete (globalThis as unknown as { document?: Document }).document;
  });
}

function createAnimator(delivery?: CardDelivery) {
  const root = new Group(); root.scale.setScalar(.72); root.position.z = -1.1;
  const pose = { headX: 0, headY: 0, transfer: 0, scale: 1, crowned: false };
  const model = {
    setHead(x: number, y: number) { pose.headX = x; pose.headY = y; },
    setTransfer(progress: number, scale = 1, crowned = false) { pose.transfer = progress; pose.scale = scale; pose.crowned = crowned; },
  } as unknown as PrinterModel;
  return { animator: new CardAnimator(root, model, delivery), root, pose };
}

const task = (tier?: 1 | 2 | 3 | 4): PrintTask => ({ taskId: `test-${tier}`, userId: 'test', nickname: '测试头像',
  avatarUrl: '', score: 88, source: 'mock', createdAt: 0, ...(tier ? { tier } : {}) });
const state = (phase: string, phaseProgress = 0, paused = false) => ({ phase, phaseProgress, paused,
  printProgress: phase === 'printing' ? phaseProgress : phase === 'ejecting' || phase === 'returning' ? 1 : 0 });

test('四档头像使用实际立牌尺寸与边框，裁剪、截面、扫描及归位共享同一尺寸', () => withCanvas(async () => {
  const { animator, root, pose } = createAnimator();
  try {
    for (const tier of [undefined, 1, 2, 3, 4] as const) {
      await animator.begin(task(tier), 1);
      const scale = tier && tier >= 3 ? LARGE_AVATAR_SCALE : 1;
      const crowned = !!tier && tier >= 2;
      const buildHeight = 1.85;
      const card = root.children.find(child => child.name.startsWith('头像立牌'))!;
      assert.equal(card.scale.x, STANDEE_SCALE * scale);
      assert.equal(!!card.getObjectByName('金属头像边框'), !!tier && tier >= 2);
      assert.equal(!!card.getObjectByName('立体金皇冠'), crowned);
      if (tier && tier >= 3) assert.ok(card.scale.x / STANDEE_SCALE >= 1.55, '大头像必须明显大于普通头像');
      assert.equal(animator.cardCount, 1);
      animator.update(state('printing', .5), .1);
      assert.deepEqual({ x: pose.headX, y: pose.headY }, scanPosition(.5, scale));
      const base = card.children[0] as Mesh;
      const clip = (base.material as MeshStandardMaterial).clippingPlanes![0];
      assert.ok(Math.abs(clip.constant - (BED_Y + buildHeight * STANDEE_SCALE * scale * .5) * .72) < 1e-10);
      const cutSurface = root.children.find(child => child !== card)!;
      assert.equal(cutSurface.scale.x, STANDEE_SCALE * scale);
      animator.update(state('ejecting', .18), .1);
      assert.equal(pose.headX, HOME_X); assert.equal(pose.headY, homeHeight(scale, crowned));
      assert.equal(pose.scale, scale);
      assert.equal(pose.crowned, crowned);
      assert.ok(pose.headY > BED_Y + buildHeight * STANDEE_SCALE * scale, '夹紧前喷头已高于完整立牌');
      const bounds = new Box3().setFromObject(card), size = bounds.getSize(new Vector3());
      assert.ok(size.y <= ((crowned ? CROWN_BUILD_HEIGHT : buildHeight) + .01) * STANDEE_SCALE * scale * .72);
      if (crowned) {
        const crownSize = new Box3().setFromObject(card.getObjectByName('立体金皇冠')!).getSize(new Vector3());
        assert.ok(crownSize.y > .30 * STANDEE_SCALE * scale * .72, '连接片与冠顶保留完整的立体结构');
      }
      animator.reset();
    }
  } finally { animator.dispose(); }
}));

test('头像打印结束同帧显示皇冠与外圈柔光，打印时没有提前光效或皇冠切面', () => withCanvas(async () => {
  const { animator, root, pose } = createAnimator();
  try {
    for (const tier of [2, 3, 4] as const) {
      await animator.begin(task(tier), tier);
      const card = root.children.find(child => child.name.startsWith('头像立牌')) as Group;
      const decorations = card.getObjectByName('皇冠与外圈光效') as Group;
      const glow = card.getObjectByName('头像外圈柔光') as Mesh;
      const crown = card.getObjectByName('立体金皇冠') as Group;
      const orbit = card.getObjectByName('边框流光') as Group;
      assert.equal(crown.parent, decorations); assert.equal(glow.parent, decorations);
      assert.equal(decorations.visible, false);
      for (const progress of [0, .5, .91, .9999]) {
        animator.update(state('printing', progress), .1);
        assert.equal(decorations.visible, false); assert.equal(orbit.rotation.z, 0);
        assert.deepEqual({ x: pose.headX, y: pose.headY }, scanPosition(progress, tier >= 3 ? LARGE_AVATAR_SCALE : 1));
      }
      const surfaces = root.children.find(child => child !== card) as Group;
      assert.equal(surfaces.children.length, 3, '只打印头像本体，不能提前显示皇冠截面');
      animator.update(state('ejecting', 0, true), .1);
      assert.equal(decorations.visible, true); assert.equal(orbit.rotation.z, 0);
      const clip = ((card.children[0] as Mesh).material as MeshStandardMaterial).clippingPlanes![0];
      assert.equal(clip.constant, 100, '皇冠出现时已完整解除裁剪');
      animator.update(state('ejecting', .1), .1);
      const rotation = orbit.rotation.z, opacity = (glow.material as { opacity: number }).opacity;
      assert.ok(rotation > 0);
      animator.update(state('ejecting', .1, true), .1);
      assert.equal(orbit.rotation.z, rotation); assert.equal((glow.material as { opacity: number }).opacity, opacity);
      animator.reset();
    }
    await animator.begin(task(1), 1);
    const ordinary = root.children.find(child => child.name.startsWith('头像立牌'))!;
    animator.update(state('ejecting', 0), .1);
    assert.equal(ordinary.getObjectByName('立体金皇冠'), undefined);
    assert.equal(ordinary.getObjectByName('头像外圈柔光'), undefined);
  } finally { animator.dispose(); }
}));

test('跳过打印结束画面仍同步显示装饰，外圈柔光中心透明且不会盖住照片', () => withCanvas(async () => {
  let delivered: Group | undefined;
  const { animator } = createAnimator({ deliver: card => { delivered = card; } });
  try {
    await animator.begin(task(4), 4); animator.complete();
    assert.ok(delivered);
    const decorations = delivered.getObjectByName('皇冠与外圈光效')!;
    assert.equal(decorations.visible, true);
    const glow = delivered.getObjectByName('头像外圈柔光') as Mesh;
    const image = (glow.material as MeshBasicMaterial).map!.image as { data: Uint8Array; width: number; height: number };
    let visiblePixels = 0;
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const radius = Math.hypot((x + .5) / image.width - .5, (y + .5) / image.height - .5) * 1.68;
      const alpha = image.data[(y * image.width + x) * 4 + 3];
      if (radius < .736) assert.equal(alpha, 0, '照片区域必须完全透明');
      if (alpha > 0) visiblePixels++;
    }
    assert.ok(visiblePixels > 0);
    animator.update(state('loading'), .1);
    assert.equal(decorations.visible, true);
    assert.equal(((delivered.children[0] as Mesh).material as MeshStandardMaterial).clippingPlanes![0].constant, 100);
  } finally { animator.dispose(); }
}));

test('新皇冠主体始终位于照片上方，两种镜头下搬运与运输均不遮挡照片', () => withCanvas(async () => {
  const { animator, root } = createAnimator();
  const camera = new PerspectiveCamera(39, 9 / 16, .1, 80), vertex = new Vector3();
  function projectedBounds(object: Group | Mesh) {
    let min = Infinity, max = -Infinity;
    object.updateWorldMatrix(true, true);
    object.traverse(part => {
      if (!(part instanceof Mesh)) return;
      const positions = part.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        vertex.fromBufferAttribute(positions, i).applyMatrix4(part.matrixWorld).project(camera);
        min = Math.min(min, vertex.y); max = Math.max(max, vertex.y);
      }
    });
    return { min, max };
  }
  try {
    for (const workshop of [false, true]) for (const tier of [2, 3] as const) {
      root.scale.setScalar(workshop ? .72 : 1); root.position.z = workshop ? -1.1 : 0;
      camera.position.set(...(workshop ? [-2.441, 9.757, 24.565] : [-2.5, 8.4, 18.8]) as [number, number, number]);
      camera.lookAt(...(workshop ? [.174, 1.65, .819] : [-.5, 2.1, .65]) as [number, number, number]);
      camera.updateMatrixWorld();
      await animator.begin(task(tier), tier);
      const card = root.children.find(child => child.name.startsWith('头像立牌')) as Group;
      const ornament = card.getObjectByName('皇冠装饰主体') as Group, face = card.getObjectByName('头像照片') as Mesh;
      const assertClear = () => {
        const gap = (projectedBounds(ornament).min - projectedBounds(face).max) * 1920 / 2;
        assert.ok(gap > 1, `皇冠与头像投影应有可见间隙：workshop=${workshop}, tier=${tier}, gap=${gap}`);
      };
      for (let i = 0; i <= 100; i++) {
        const p = transferPosition(i / 100); card.position.set(p.x, p.y, p.z); assertClear();
      }
      if (workshop) for (let i = 0; i <= 100; i++) {
        const p = railPose(UNLOAD_DISTANCE * i / 100);
        card.position.set(p.x / .72, TRAIN_DOCK.y / .72, (p.z + 1.1) / .72); assertClear();
      }
      card.getObjectByName('立体金皇冠')!.traverse(part => {
        if (part instanceof Mesh) assert.equal(part.castShadow, false, '皇冠不向头像投下暗条');
      });
      animator.reset();
    }
  } finally { animator.dispose(); }
}));

test('交付携带原任务，边框继续运动且暂停冻结，重置与迟到回调只释放一次', () => withCanvas(async () => {
  let delivered: { card: Group; release: () => void; task: PrintTask } | undefined;
  const { animator, pose } = createAnimator({ deliver: (card, release, input) => { delivered = { card, release, task: input }; } });
  const input = task(4);
  try {
    await animator.begin(input, 4);
    animator.update(state('ejecting', 1), .1);
    animator.complete();
    assert.ok(delivered); assert.equal(delivered.task, input); assert.equal(animator.cardCount, 1);
    const orbit = delivered.card.getObjectByName('边框流光')!;
    const before = orbit.rotation.z;
    animator.update(state('returning', .1), .1);
    assert.ok(orbit.rotation.z > before);
    assert.equal(pose.scale, LARGE_AVATAR_SCALE, 'active 清空后回程仍记住上一张卡的夹爪高度');
    assert.equal(pose.crowned, true);
    const paused = orbit.rotation.z;
    animator.update(state('returning', .1, true), .1);
    assert.equal(orbit.rotation.z, paused);
    const materials = new Set<MeshStandardMaterial>(), textures = new Set<Texture>();
    delivered.card.traverse(object => {
      if (!(object instanceof Mesh)) return;
      const material = object.material as MeshStandardMaterial;
      materials.add(material); if (material.map) textures.add(material.map);
    });
    let materialDisposals = 0, textureDisposals = 0;
    materials.forEach(material => material.addEventListener('dispose', () => materialDisposals++));
    textures.forEach(texture => texture.addEventListener('dispose', () => textureDisposals++));
    animator.reset(); delivered.release(); animator.reset();
    assert.equal(animator.cardCount, 0);
    assert.equal(delivered.card.parent, null);
    assert.equal(materialDisposals, materials.size);
    assert.equal(textureDisposals, 2);
    assert.equal(pose.scale, 1);
  } finally { animator.dispose(); }
}));

test('原版连续大头像按实际宽度排列，并及时回收超出传送带容量的旧卡', () => withCanvas(async () => {
  const { animator, root } = createAnimator();
  try {
    for (let index = 0; index < 4; index++) {
      await animator.begin(task(3), index);
      animator.update(state('ejecting', 1), .1);
      animator.complete();
    }
    assert.equal(animator.cardCount, 2);
    const cards = root.children.filter(child => child.name.startsWith('头像立牌'));
    const first = new Box3().setFromObject(cards[0]), second = new Box3().setFromObject(cards[1]);
    assert.equal(first.intersectsBox(second), false);
    animator.reset();
    for (let index = 0; index < 3; index++) { await animator.begin(task(), index); animator.complete(); }
    assert.equal(animator.cardCount, 3, '普通头像保留原有三张展示容量');
  } finally { animator.dispose(); }
}));
