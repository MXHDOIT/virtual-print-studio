import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { ArrivalGiftId } from '../printing/PrintTask';

export const ARRIVAL_GIFTS: Record<ArrivalGiftId, { name: string; blessing: string }> = {
  'fortune-cat': { name: '招财猫', blessing: '福气常伴，日日有喜' },
  'gold-ingot': { name: '金元宝', blessing: '收获满满，好运相随' },
  flower: { name: '花束', blessing: '心有繁花，所遇皆美好' },
  cake: { name: '蛋糕', blessing: '生活有甜，每天都值得庆祝' },
};

class GiftResources {
  readonly geometries = new Map<string, THREE.BufferGeometry>();
  readonly materials = new Map<string, THREE.MeshStandardMaterial>();
  users = 0;
  geometry(key: string, create: () => THREE.BufferGeometry) {
    let value = this.geometries.get(key);
    if (!value) { value = create(); this.geometries.set(key, value); }
    return value;
  }
  material(color: string, metalness = .05, roughness = .42) {
    const key = `${color}/${metalness}/${roughness}`;
    let value = this.materials.get(key);
    if (!value) { value = new THREE.MeshStandardMaterial({ color, metalness, roughness }); this.materials.set(key, value); }
    return value;
  }
  release() {
    if (--this.users > 0) return;
    this.geometries.forEach(value => value.dispose()); this.materials.forEach(value => value.dispose());
    this.geometries.clear(); this.materials.clear();
  }
}

/** Four retained ornaments. Visibility changes reuse their geometry and materials. */
export class GiftProp {
  readonly root = new THREE.Group();
  private readonly models = new Map<ArrivalGiftId, THREE.Group>();
  private disposed = false;

  constructor(parent: THREE.Object3D, private readonly resources = new GiftResources()) {
    resources.users++; parent.add(this.root); this.root.name = '四种到站摆件';
    for (const id of Object.keys(ARRIVAL_GIFTS) as ArrivalGiftId[]) {
      const model = new THREE.Group(); model.name = ARRIVAL_GIFTS[id].name; this.models.set(id, model); this.root.add(model);
      this.cylinder(model, .29, .285, .025, [0, .0125, 0], '#bca064', .78);
      if (id === 'fortune-cat') this.buildCat(model);
      if (id === 'gold-ingot') this.buildIngot(model);
      if (id === 'flower') this.buildFlower(model);
      if (id === 'cake') this.buildCake(model);
    }
    this.show(null);
  }

  createSibling(parent: THREE.Object3D) { return new GiftProp(parent, this.resources); }
  show(id: ArrivalGiftId | null) {
    this.root.visible = id !== null;
    this.models.forEach((model, key) => { model.visible = key === id; });
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.root.removeFromParent(); this.root.clear(); this.resources.release();
  }

  private mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, position: number[], color: string, metalness = .05) {
    const mesh = new THREE.Mesh(geometry, this.resources.material(color, metalness));
    mesh.position.set(position[0], position[1], position[2]); mesh.castShadow = mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }
  private sphere(parent: THREE.Object3D, size: number[], position: number[], color: string, metalness = .05) {
    const mesh = this.mesh(parent, this.resources.geometry('sphere', () => new THREE.SphereGeometry(1, 20, 14)), position, color, metalness);
    mesh.scale.set(size[0], size[1], size[2]); return mesh;
  }
  private cylinder(parent: THREE.Object3D, top: number, bottom: number, height: number, position: number[], color: string, metalness = .05) {
    return this.mesh(parent, this.resources.geometry(`cylinder/${top}/${bottom}/${height}`, () => new THREE.CylinderGeometry(top, bottom, height, 24)), position, color, metalness);
  }
  private box(parent: THREE.Object3D, size: number[], position: number[], color: string, metalness = .05) {
    return this.mesh(parent, this.resources.geometry(`box/${size.join('/')}`, () => new RoundedBoxGeometry(size[0], size[1], size[2], 1, .008)), position, color, metalness);
  }

  private buildCat(r: THREE.Group) {
    const cream = '#f1e7ce', red = '#a93931', gold = '#d9ab4b', dark = '#46392b';
    this.sphere(r, [.18, .23, .15], [0, .25, 0], cream);
    this.sphere(r, [.165, .145, .14], [0, .49, .014], cream);
    for (const side of [-1, 1]) {
      const ear = this.cylinder(r, 0, .075, .14, [side * .11, .607, .005], cream); ear.rotation.z = -side * .2;
      const pink = this.cylinder(r, 0, .043, .095, [side * .11, .606, .04], '#d08b7b'); pink.rotation.z = -side * .2;
      this.sphere(r, [.052, .036, .07], [side * .10, .061, .09], cream);
      this.sphere(r, [.012, .017, .009], [side * .06, .5, .146], dark);
      this.sphere(r, [.03, .012, .008], [side * .106, .458, .124], '#d79a84');
      for (const row of [-1, 1]) { const whisker = this.box(r, [.06, .006, .006], [side * .102, .473 + row * .012, .143], dark); whisker.rotation.z = side * row * .12; }
    }
    this.sphere(r, [.018, .014, .012], [0, .473, .153], '#be746b');
    this.cylinder(r, .145, .145, .031, [0, .37, 0], red);
    this.sphere(r, [.032, .036, .024], [0, .342, .146], gold, .72);
    this.box(r, [.014, .004, .006], [0, .337, .171], dark);
    const paw = this.sphere(r, [.065, .13, .055], [.2, .435, .02], cream); paw.rotation.z = -.12;
    for (const x of [.181, .204, .227]) this.box(r, [.005, .024, .005], [x, .51, .074], gold, .4);
    const coin = this.cylinder(r, .09, .09, .021, [-.085, .23, .135], gold, .8); coin.rotation.x = Math.PI / 2;
    this.box(r, [.026, .043, .006], [-.085, .23, .15], red);
  }

  private buildIngot(r: THREE.Group) {
    const gold = '#dfa82d';
    const hull = this.resources.geometry('ingot-hull', () => {
      const shape = new THREE.Shape(); shape.moveTo(-.27, .26);
      shape.bezierCurveTo(-.27, .08, -.16, .025, 0, .025); shape.bezierCurveTo(.16, .025, .27, .08, .27, .26);
      shape.bezierCurveTo(.16, .18, -.16, .18, -.27, .26);
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: .24, bevelEnabled: true, bevelSize: .025, bevelThickness: .025, bevelSegments: 3, steps: 1, curveSegments: 16 });
      geometry.translate(0, 0, -.12); return geometry;
    });
    this.mesh(r, hull, [0, .025, 0], gold, .86);
    this.sphere(r, [.16, .11, .14], [0, .24, 0], '#f4c75b', .85);
    this.sphere(r, [.07, .025, .09], [-.22, .285, 0], '#f4ca65', .8);
    this.sphere(r, [.07, .025, .09], [.22, .285, 0], '#f4ca65', .8);
    for (const x of [-.08, 0, .08]) { const coin = this.cylinder(r, .047, .047, .012, [x, .044, .18], '#b88a2e', .82); coin.rotation.x = .1; }
  }

  private buildFlower(r: THREE.Group) {
    this.cylinder(r, .17, .07, .29, [0, .185, 0], '#c9b38a');
    this.cylinder(r, .085, .085, .04, [0, .15, 0], '#a24d62');
    for (const side of [-1, 1]) { const bow = this.sphere(r, [.075, .035, .025], [side * .06, .15, .1], '#c46e7c'); bow.rotation.z = side * .4; }
    const colors = ['#c55570', '#ebac9b', '#efcf91', '#ac5c78', '#e4a5b8', '#f0dac0', '#cf6a80'];
    for (let i = 0; i < 7; i++) {
      const angle = i * 2.4, radius = i === 0 ? 0 : .14;
      const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius, y = .45 + (i === 0 ? .1 : (i % 2) * .035);
      const stem = this.cylinder(r, .009, .009, .34, [x / 2, .32, z / 2], '#45644a'); stem.rotation.z = -x * 1.8; stem.rotation.x = z * 1.8;
      const leaf = this.sphere(r, [.07, .018, .035], [x, .36, z], '#56704b'); leaf.rotation.z = angle;
      for (let petal = 0; petal < 5; petal++) {
        const a = petal * Math.PI * 2 / 5;
        const mesh = this.sphere(r, [.038, .035, .046], [x + Math.cos(a) * .043, y + Math.sin(a) * .043, z + .025], colors[i]); mesh.rotation.z = a;
      }
      this.sphere(r, [.029, .029, .025], [x, y, z + .053], '#e4bb64');
    }
  }

  private buildCake(r: THREE.Group) {
    this.cylinder(r, .235, .235, .21, [0, .145, 0], '#ce8f87');
    this.cylinder(r, .24, .24, .036, [0, .266, 0], '#f0e1be');
    this.cylinder(r, .16, .16, .14, [0, .35, 0], '#e5b6a0');
    this.cylinder(r, .167, .167, .028, [0, .432, 0], '#f7e7c7');
    for (let i = 0; i < 10; i++) {
      const a = i / 10 * Math.PI * 2;
      this.sphere(r, [.027, .045, .026], [Math.cos(a) * .223, .24, Math.sin(a) * .223], '#f3e3c2');
      if (i % 2 === 0) this.sphere(r, [.032, .04, .032], [Math.cos(a) * .12, .468, Math.sin(a) * .12], '#b44f54');
    }
    for (const x of [-.07, .07]) {
      this.cylinder(r, .014, .014, .13, [x, .515, 0], '#5a8a88');
      this.sphere(r, [.014, .028, .014], [x, .598, 0], '#e9b14c');
    }
  }
}
