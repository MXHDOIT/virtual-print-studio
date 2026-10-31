import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const ease = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };

/** One opaque, reusable package; every gift travels inside the same silhouette. */
export class GiftPackage {
  readonly root = new THREE.Group();
  private readonly lid = new THREE.Group();
  private readonly platform: THREE.Mesh;
  private readonly lift: THREE.Mesh;
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private liftHeight = .04;
  private disposed = false;

  constructor(parent: THREE.Object3D) {
    this.root.name = '统一封装礼盒'; parent.add(this.root);
    const box = this.geometry(new THREE.BoxGeometry(1, 1, 1));
    const paint = this.material('#264f46', .22, .48);
    const trim = this.material('#c4a66b', .68, .31);
    const lining = this.material('#dbcdb0', .05, .7);
    const addBox = (host: THREE.Object3D, size: number[], position: number[], material: THREE.Material) => {
      const mesh = new THREE.Mesh(box, material);
      mesh.scale.set(size[0], size[1], size[2]); mesh.position.set(position[0], position[1], position[2]);
      mesh.castShadow = mesh.receiveShadow = true; host.add(mesh); return mesh;
    };
    // Hollow walls supply natural occlusion as the lid opens. The closed
    // footprint including trim remains below the 0.80 m roof hatch.
    addBox(this.root, [.66, .035, .66], [0, .0175, 0], paint);
    for (const side of [-1, 1]) {
      addBox(this.root, [.025, .605, .66], [side * .3175, .3375, 0], paint);
      addBox(this.root, [.61, .605, .025], [0, .3375, side * .3175], paint);
      addBox(this.root, [.026, .018, .664], [side * .318, .624, 0], trim);
      addBox(this.root, [.612, .018, .026], [0, .624, side * .318], trim);
      addBox(this.root, [.065, .59, .006], [0, .333, side * .333], trim);
    }
    this.lid.position.set(0, .64, -.35); this.root.add(this.lid);
    const lidMesh = new THREE.Mesh(this.geometry(new RoundedBoxGeometry(.70, .055, .70, 2, .012)), paint);
    lidMesh.position.set(0, .0275, .35); lidMesh.castShadow = lidMesh.receiveShadow = true; this.lid.add(lidMesh);
    addBox(this.lid, [.66, .009, .66], [0, -.0045, .35], lining);
    addBox(this.lid, [.07, .006, .704], [0, .058, .35], trim);
    addBox(this.lid, [.704, .006, .07], [0, .059, .35], trim);
    const bow = this.geometry(new THREE.TorusGeometry(.085, .015, 8, 32));
    for (const side of [-1, 1]) {
      const loop = new THREE.Mesh(bow, trim);
      loop.scale.set(1, .58, 1); loop.rotation.x = -Math.PI / 2; loop.rotation.z = side * .25;
      loop.position.set(side * .078, .084, .35); loop.castShadow = true; this.lid.add(loop);
    }
    addBox(this.lid, [.055, .043, .055], [0, .087, .35], trim);
    this.platform = addBox(this.root, [.58, .025, .58], [0, .0275, 0], lining);
    this.lift = new THREE.Mesh(this.geometry(new THREE.CylinderGeometry(.055, .055, 1, 12)), trim);
    this.lift.castShadow = true; this.root.add(this.lift);
    this.setOpen(0); this.root.visible = false;
  }

  get contentHeight() { return this.liftHeight; }

  setOpen(progress: number) {
    const p = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
    this.lid.rotation.x = -1.92 * ease(p);
    this.liftHeight = .04 + .62 * ease((p - .1) / .9);
    this.platform.position.y = this.liftHeight - .0125;
    const length = Math.max(.001, this.platform.position.y - .035);
    this.lift.scale.y = length; this.lift.position.y = .035 + length / 2;
    this.lift.visible = p > .1;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.root.removeFromParent(); this.root.clear();
    this.geometries.forEach(value => value.dispose()); this.materials.forEach(value => value.dispose());
  }

  private geometry<T extends THREE.BufferGeometry>(value: T): T { this.geometries.add(value); return value; }
  private material(color: string, metalness: number, roughness: number) {
    const value = new THREE.MeshStandardMaterial({ color, metalness, roughness }); this.materials.add(value); return value;
  }
}
