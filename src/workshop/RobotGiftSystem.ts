import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PrintSnapshot } from '../printing/PrintController';
import type { InteractionSnapshot } from '../interaction/InteractionController';
import { deliveryPose, RobotMotion, smoothStep } from './robotMotion';
import { GIFT_LOAD_DISTANCE, GIFT_LOADING_SECONDS, railPose, TAIL_BEHIND, TRAIN_DOCK } from './trainMotion';

const LOADING_TAIL = railPose(GIFT_LOAD_DISTANCE - TAIL_BEHIND);

/** Reusable physical props: an enamel assistant and a rail-bound gift trolley. */
export class RobotGiftSystem {
  readonly root = new THREE.Group();
  private readonly motion = new RobotMotion();
  private readonly geometries = new Map<string, THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly cream = this.material('#e5dac2', .39, .25);
  private readonly teal = this.material('#214c4b', .43, .48);
  private readonly brass = this.material('#ba9351', .28, .82);
  private readonly dark = this.material('#18242a', .47, .65);
  private readonly rubber = this.material('#151b1d', .92, .03);
  private readonly orange = this.material('#bc6941', .48, .38);
  private readonly glass = this.material('#0d252c', .2, .35);
  private readonly pink = this.material('#cf8c77', .65, .07);
  private readonly ivory = this.material('#f4e4bf', .68, .03);
  private readonly leaf = this.material('#456a48', .7, .05);
  private readonly eyeMaterial = this.glow('#ffe4a5', .8);
  private readonly badgeMaterial = this.glow('#77cdb2', .35);
  private readonly robot = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly leftArm = new THREE.Group();
  private readonly rightArm = new THREE.Group();
  private readonly leftElbow = new THREE.Group();
  private readonly rightElbow = new THREE.Group();
  private readonly loadingHands: THREE.Mesh[] = [];
  private readonly otherHandPosition = new THREE.Vector3();
  private readonly loadingTarget = new THREE.Vector3();
  private readonly loadingElbow = new THREE.Vector3();
  private readonly loadingDirection = new THREE.Vector3();
  private readonly loadingBend = new THREE.Vector3();
  private readonly loadingUpper = new THREE.Vector3();
  private readonly loadingLower = new THREE.Vector3();
  private readonly down = new THREE.Vector3(0, -1, 0);
  private readonly loadingRotation = new THREE.Quaternion();
  private readonly eyes: THREE.Mesh[] = [];
  private readonly cart = new THREE.Group();
  private readonly lid = new THREE.Group();
  private readonly contents = new THREE.Group();
  private readonly cake = new THREE.Group();
  private readonly flowers = new THREE.Group();
  private readonly door = new THREE.Group();
  private readonly wheels: THREE.Mesh[] = [];
  private readonly deliveryLamp = this.glow('#ffd78a', .15);
  private elapsed = 0;
  private disposed = false;

  constructor(parent: THREE.Object3D) {
    this.root.name = '工坊助手与机械送礼';
    parent.add(this.root);
    this.buildRobot(); this.buildDepot(); this.buildCart();
    this.applyPose('idle', 0, false);
  }

  update(deltaSeconds: number, snapshot: PrintSnapshot, feedback: InteractionSnapshot) {
    if (this.disposed) return;
    const dt = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? Math.min(deltaSeconds, .1) : 0;
    this.motion.observe(feedback); this.motion.update(dt);
    if (!snapshot.paused) this.elapsed += dt;
    const state = this.motion.snapshot;
    const action = state.active;
    this.applyPose(snapshot.phase, snapshot.phaseProgress, snapshot.paused);
    const responding = state.likeRemaining > 0;
    const pulse = responding ? .45 + .55 * Math.sin((2 - state.likeRemaining) * Math.PI * 2.5) ** 2 : 0;
    this.badgeMaterial.emissiveIntensity = .22 + pulse * 2;
    this.eyeMaterial.emissiveIntensity = .7 + pulse * .65;
    this.cart.visible = !!action && action.kind !== 'sparkle';
    this.door.position.y = 0;
    this.deliveryLamp.emissiveIntensity = .15;
    if (!action) return;
    const t = action.elapsed;
    if (action.kind === 'sparkle') {
      const raised = smoothStep(0, .45, t) * (1 - smoothStep(2.65, 3.4, t));
      this.rightArm.rotation.z = .12 + raised * 2.3;
      this.rightElbow.rotation.z = -.12 + raised * (.25 + .35 * Math.sin(t * 8));
      this.head.rotation.y = -.12 + raised * .18 * Math.sin(t * 3);
      this.head.rotation.x = raised * .1;
      return;
    }
    const pose = deliveryPose(t);
    this.cart.position.set(3.43 - .22 * pose.atStation, 0, -2.15 + 2.45 * pose.atStation);
    this.cart.rotation.y = -.09;
    for (const wheel of this.wheels) wheel.rotation.x = pose.atStation * 2.45 / .095;
    this.lid.rotation.x = -pose.lid * 1.65;
    this.contents.position.y = .37 + pose.present * .2;
    this.contents.visible = pose.lid > .16;
    this.cake.visible = action.kind === 'halo';
    this.flowers.visible = action.kind === 'celebration';
    this.door.position.y = pose.door * 1.18;
    this.deliveryLamp.emissiveIntensity = .35 + pose.door * .8;
    const presenting = smoothStep(2, 2.7, t) * (1 - smoothStep(4.5, 5.15, t));
    const bow = Math.sin(Math.max(0, Math.min(1, (t - 2.75) / 1.1)) * Math.PI) * .2;
    this.head.rotation.set(bow, .22 * pose.atStation, -.04 * presenting);
    this.torso.rotation.x = bow * .4;
    this.rightArm.rotation.z = .15 + presenting * .95;
    this.rightArm.rotation.x = -presenting * .4;
    this.rightElbow.rotation.x = -presenting * .75;
    this.leftArm.rotation.z = -.12 - presenting * .38;
    this.leftElbow.rotation.x = -presenting * .5;
  }

  reset() {
    this.motion.reset(); this.elapsed = 0;
    this.applyPose('idle', 0, false);
    this.cart.visible = false; this.door.position.y = 0;
    this.lid.rotation.x = 0; this.contents.visible = false;
    this.badgeMaterial.emissiveIntensity = .22;
    this.deliveryLamp.emissiveIntensity = .15;
  }

  diagnostics() {
    const state = this.motion.snapshot;
    return { giftAction: state.active?.kind ?? null, giftElapsed: state.active?.elapsed ?? 0,
      giftNickname: state.active?.nickname ?? '', giftCount: state.active?.count ?? 0, giftMerged: state.active?.merged ?? false,
      waitingGiftActions: state.waiting.length, processedGiftActions: state.processed,
      mergedGiftActions: state.coalesced, robotHeight: 1.6, trolleyVisible: this.cart.visible };
  }

  /** Called only while the complete train is stopped in front of the assistant. */
  applyLoadingVisit(elapsed: number) {
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > GIFT_LOADING_SECONDS || this.disposed) return;
    const returned = smoothStep(2, GIFT_LOADING_SECONDS, elapsed);
    const approach = smoothStep(0, 1, elapsed) * (1 - returned);
    this.robot.position.set(2.57, 0, -.2 + .68 * approach);
    this.robot.rotation.y = -.12 * (1 - approach);
    this.torso.rotation.set(0, 0, 0);
    const holding = 1 - returned;
    this.head.rotation.set(.14 * holding, 0, 0);
    this.leftArm.rotation.set(-.7 * holding, 0, THREE.MathUtils.lerp(-.12, .35, holding));
    this.rightArm.rotation.set(-.7 * holding, 0, THREE.MathUtils.lerp(.12, -.35, holding));
    this.leftElbow.rotation.set(THREE.MathUtils.lerp(-.12, -.87, holding), 0, 0);
    this.rightElbow.rotation.copy(this.leftElbow.rotation);
    this.leftElbow.scale.y = this.rightElbow.scale.y = 1;
    const reach = smoothStep(1, 2, elapsed) * (1 - returned);
    if (reach > 0) {
      this.extendLoadingArm(this.leftArm, this.leftElbow, this.loadingHands[0], -1, reach);
      this.extendLoadingArm(this.rightArm, this.rightElbow, this.loadingHands[1], 1, reach);
    }
  }

  /** Retained forearm sections telescope while both palms lower the sealed box. */
  private extendLoadingArm(arm: THREE.Group, elbow: THREE.Group, palm: THREE.Mesh, side: number, reach: number) {
    palm.getWorldPosition(this.loadingTarget);
    this.loadingLower.set(LOADING_TAIL.x + side * .22, TRAIN_DOCK.y - .05, LOADING_TAIL.z);
    this.root.localToWorld(this.loadingLower);
    this.loadingTarget.lerp(this.loadingLower, reach);
    this.torso.worldToLocal(this.loadingTarget);
    elbow.getWorldPosition(this.loadingElbow); this.torso.worldToLocal(this.loadingElbow);
    this.loadingDirection.subVectors(this.loadingTarget, arm.position);
    const distance = this.loadingDirection.length(); this.loadingDirection.divideScalar(distance);
    // Keep a small elbow bend instead of stretching the original short links.
    const upperLength = .32, lowerLength = Math.max(Math.hypot(.32, .005), distance - .24);
    const along = (upperLength * upperLength - lowerLength * lowerLength + distance * distance) / (2 * distance);
    const rise = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
    this.loadingBend.subVectors(this.loadingElbow, arm.position);
    this.loadingBend.addScaledVector(this.loadingDirection, -this.loadingBend.dot(this.loadingDirection)).normalize();
    this.loadingElbow.copy(arm.position).addScaledVector(this.loadingDirection, along).addScaledVector(this.loadingBend, rise);
    this.loadingUpper.subVectors(this.loadingElbow, arm.position).normalize();
    arm.quaternion.setFromUnitVectors(this.down, this.loadingUpper);
    this.loadingLower.subVectors(this.loadingTarget, this.loadingElbow);
    this.loadingRotation.copy(arm.quaternion).invert(); this.loadingLower.applyQuaternion(this.loadingRotation).normalize();
    elbow.scale.y = Math.sqrt(lowerLength * lowerLength - .005 * .005) / .32;
    this.loadingUpper.set(0, -.32 * elbow.scale.y, .005).normalize();
    elbow.quaternion.setFromUnitVectors(this.loadingUpper, this.loadingLower);
  }

  /** The gift's base rests on the live palms from the first carrying frame. */
  getLoadingGiftPosition(target: THREE.Vector3) {
    this.loadingHands[0].getWorldPosition(target);
    this.loadingHands[1].getWorldPosition(this.otherHandPosition);
    target.add(this.otherHandPosition).multiplyScalar(.5);
    target.y += .05;
    return target;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.motion.reset(); this.root.removeFromParent();
    this.geometries.forEach(value => value.dispose());
    this.materials.forEach(value => value.dispose()); this.textures.forEach(value => value.dispose());
    this.root.clear();
  }

  private applyPose(phase: string, progress: number, paused: boolean) {
    this.robot.position.set(2.57, 0, -.2); this.robot.rotation.y = -.12;
    this.torso.rotation.set(0, 0, 0);
    this.head.rotation.set(0, -.12 + Math.sin(this.elapsed * .65) * .08, 0);
    this.leftArm.rotation.set(0, 0, -.12); this.rightArm.rotation.set(0, 0, .12);
    this.leftElbow.rotation.set(-.12, 0, 0); this.rightElbow.rotation.set(-.12, 0, 0);
    this.leftElbow.scale.y = this.rightElbow.scale.y = 1;
    const blink = this.elapsed % 7.7;
    for (const eye of this.eyes) eye.scale.y = blink > 7.5 && blink < 7.62 ? .16 : 1;
    if (phase === 'printing' || phase === 'feeding') {
      this.head.rotation.y = -.35;
      this.head.rotation.x = .12 + (paused ? 0 : Math.sin(this.elapsed * 2.3) * .035);
      this.leftArm.rotation.z = -.34;
      this.leftElbow.rotation.x = -.5;
    }
    if (phase === 'ejecting' || phase === 'returning') {
      const show = phase === 'ejecting' ? smoothStep(.25, .8, progress) : 1 - smoothStep(.25, 1, progress);
      this.head.rotation.y = -.5 * show;
      this.leftArm.rotation.set(-.3 * show, 0, -.15 - .95 * show);
      this.leftElbow.rotation.x = -.55 * show;
    }
  }

  private buildRobot() {
    this.root.add(this.robot);
    this.box(this.robot, [.62, .2, .48], [0, .19, 0], this.teal, .055);
    this.box(this.robot, [.51, .035, .46], [0, .305, 0], this.brass, .01);
    for (const x of [-.32, .32]) for (const z of [-.13, .13]) {
      this.cylinder(this.robot, .115, .075, [x, .115, z], this.rubber, 'x');
      this.cylinder(this.robot, .057, .081, [x, .115, z], this.brass, 'x');
    }
    this.cylinder(this.robot, .12, .13, [0, .37, 0], this.dark);
    this.robot.add(this.torso); this.torso.position.y = .44;
    this.box(this.torso, [.56, .48, .42], [0, .23, 0], this.cream, .08);
    this.box(this.torso, [.4, .29, .025], [0, .23, .218], this.teal, .035);
    this.box(this.torso, [.105, .09, .018], [-.095, .27, .237], this.badgeMaterial, .018);
    this.label(this.torso, '02', [.09, .27, .24], [.12, .11], '#ddd1ad', '#214c4b');
    for (const x of [-.16, .16]) for (const y of [.13, .35]) this.sphere(this.torso, .015, [x, y, .241], this.brass);
    for (let i = 0; i < 3; i++) this.box(this.torso, [.12, .014, .015], [.045, .13 + i * .025, .24], this.dark, .003);
    this.cylinder(this.torso, .095, .16, [0, .55, 0], this.brass);
    this.torso.add(this.head); this.head.position.set(0, .74, .015);
    this.box(this.head, [.67, .43, .45], [0, 0, 0], this.cream, .085);
    this.box(this.head, [.56, .29, .035], [0, .005, .23], this.dark, .065);
    this.box(this.head, [.51, .245, .018], [0, .008, .251], this.glass, .05);
    for (const x of [-.125, .125]) this.eyes.push(this.box(this.head, [.065, .09, .022], [x, .025, .267], this.eyeMaterial, .025));
    this.box(this.head, [.07, .012, .012], [0, -.061, .27], this.brass, .003);
    for (const x of [-.36, .36]) {
      this.cylinder(this.head, .087, .085, [x, -.02, -.015], this.teal, 'x');
      this.cylinder(this.head, .037, .095, [x, -.02, -.015], this.brass, 'x');
    }
    this.cylinder(this.head, .018, .18, [.21, .28, -.02], this.brass);
    this.sphere(this.head, .04, [.21, .38, -.02], this.badgeMaterial);
    for (const [arm, elbow, side] of [[this.leftArm, this.leftElbow, -1], [this.rightArm, this.rightElbow, 1]] as const) {
      this.torso.add(arm); arm.position.set(side * .36, .37, 0);
      this.sphere(arm, .095, [0, 0, 0], this.brass);
      this.box(arm, [.13, .26, .15], [0, -.16, 0], this.cream, .04);
      this.cylinder(arm, .064, .18, [0, -.32, 0], this.teal, 'z');
      arm.add(elbow); elbow.position.y = -.32;
      this.box(elbow, [.115, .23, .135], [0, -.13, 0], this.teal, .035);
      this.sphere(elbow, .061, [0, -.27, 0], this.brass);
      const palm = this.box(elbow, [.15, .095, .095], [0, -.32, .005], this.cream, .024);
      palm.name = side < 0 ? '左托掌' : '右托掌'; this.loadingHands.push(palm);
      for (const x of [-.052, .052]) this.box(elbow, [.037, .07, .075], [x, -.37, .024], this.dark, .012);
    }
  }

  private buildDepot() {
    const depot = new THREE.Group(); depot.position.set(3.43, 0, -2.15); this.root.add(depot);
    this.box(depot, [1.12, .06, 1], [0, .03, -.08], this.dark, .025);
    this.box(depot, [.13, 1.23, .92], [-.53, .66, -.13], this.cream, .02);
    this.box(depot, [.13, 1.23, .92], [.53, .66, -.13], this.cream, .02);
    this.box(depot, [1.15, .13, 1.01], [0, 1.32, -.13], this.teal, .035);
    this.box(depot, [1.0, 1.22, .08], [0, .66, -.57], this.teal, .01);
    this.box(depot, [.98, .18, .1], [0, 1.15, .38], this.orange, .018);
    this.label(depot, '礼 物 驿 站', [0, 1.16, .44], [.79, .115], '#f6e6c9', '#bc6941');
    depot.add(this.door); this.door.position.set(0, 0, .365);
    for (let i = 0; i < 10; i++) this.box(this.door, [.94, .094, .045], [0, .11 + i * .1, 0], this.teal, .01);
    this.box(this.door, [.25, .035, .035], [0, .18, .045], this.brass, .01);
    this.sphere(depot, .045, [.43, 1.16, .47], this.deliveryLamp);
    // The trolley's actual two rails terminate before the main train's loading line.
    for (const side of [-1, 1]) {
      const start = new THREE.Vector3(3.43 + side * .24, .035, -2.55);
      const end = new THREE.Vector3(3.21 + side * .24, .035, .55);
      const geometry = new THREE.TubeGeometry(new THREE.LineCurve3(start, end), 1, .019, 6, false);
      this.geometries.set(`gift-rail-${side}`, geometry);
      const rail = new THREE.Mesh(geometry, this.brass); rail.receiveShadow = true; this.root.add(rail);
    }
    for (let i = 0; i < 14; i++) {
      const z = -2.5 + i * .23;
      const x = 3.43 - .22 * ((z + 2.55) / 3.1);
      const tie = this.box(this.root, [.64, .028, .07], [x, .015, z], this.teal, .009); tie.rotation.y = -.07;
    }
    this.box(this.root, [.69, .12, .06], [3.2, .095, .58], this.orange, .012);
  }

  private buildCart() {
    this.root.add(this.cart);
    this.box(this.cart, [.59, .11, .7], [0, .2, 0], this.orange, .035);
    this.box(this.cart, [.62, .035, .74], [0, .27, 0], this.brass, .012);
    for (const x of [-.24, .24]) for (const z of [-.24, .24]) {
      this.wheels.push(this.cylinder(this.cart, .095, .075, [x, .115, z], this.rubber, 'x'));
      this.cylinder(this.cart, .04, .085, [x, .115, z], this.brass, 'x');
    }
    this.box(this.cart, [.49, .36, .48], [0, .465, 0], this.ivory, .025);
    this.box(this.cart, [.075, .365, .488], [0, .465, 0], this.teal, .008);
    this.box(this.cart, [.498, .365, .055], [0, .465, 0], this.teal, .006);
    this.label(this.cart, 'SPECIAL DELIVERY', [0, .45, .252], [.36, .065], '#8a673d', '#f4e4bf');
    this.cart.add(this.lid); this.lid.position.set(0, .66, -.26);
    this.box(this.lid, [.55, .065, .55], [0, 0, .26], this.ivory, .02);
    this.box(this.lid, [.08, .07, .554], [0, 0, .26], this.teal, .008);
    this.box(this.lid, [.55, .07, .06], [0, 0, .26], this.teal, .008);
    const bow = this.geometry('gift-bow', () => new THREE.TorusGeometry(.075, .015, 6, 16));
    for (const side of [-1, 1]) {
      const loop = this.mesh(this.lid, bow, this.teal, [side * .065, .05, .26]);
      loop.rotation.set(-Math.PI / 2, side * .4, 0); loop.scale.set(1, .68, 1);
    }
    this.cart.add(this.contents); this.contents.add(this.cake, this.flowers);
    this.cylinder(this.cake, .175, .035, [0, .01, 0], this.brass);
    this.cylinder(this.cake, .16, .13, [0, .09, 0], this.ivory);
    this.cylinder(this.cake, .165, .035, [0, .16, 0], this.pink);
    this.cylinder(this.cake, .11, .09, [0, .215, 0], this.ivory);
    this.cylinder(this.cake, .115, .025, [0, .266, 0], this.pink);
    for (let i = 0; i < 5; i++) {
      const angle = i * Math.PI * 2 / 5;
      this.sphere(this.cake, .025, [Math.sin(angle) * .08, .289, Math.cos(angle) * .08], this.orange).scale.y = 1.3;
    }
    this.cylinder(this.cake, .013, .105, [0, .31, 0], this.teal);
    this.sphere(this.cake, .019, [0, .377, 0], this.eyeMaterial).scale.set(.7, 1.8, .7);
    this.cylinder(this.flowers, .09, .17, [0, .08, 0], this.teal);
    for (let i = 0; i < 5; i++) {
      const angle = i * Math.PI * 2 / 5;
      const x = Math.sin(angle) * .09, z = Math.cos(angle) * .08, y = .27 + (i % 2) * .07;
      this.cylinder(this.flowers, .01, y, [x * .6, y / 2, z * .6], this.leaf);
      const flower = new THREE.Group(); flower.position.set(x, y, z); this.flowers.add(flower);
      this.sphere(flower, .035, [0, 0, 0], this.brass);
      for (let j = 0; j < 5; j++) {
        const theta = j * Math.PI * 2 / 5;
        this.sphere(flower, .033, [Math.sin(theta) * .038, Math.cos(theta) * .038, .012], i % 2 ? this.ivory : this.pink).scale.z = .55;
      }
      const leaf = this.sphere(this.flowers, .045, [x + .025, y * .58, z], this.leaf);
      leaf.scale.set(.45, 1, .28); leaf.rotation.z = angle;
    }
    this.cart.visible = false; this.contents.visible = false;
  }

  private material(color: string, roughness: number, metalness: number) {
    const material = new THREE.MeshStandardMaterial({ color, roughness, metalness }); this.materials.add(material); return material;
  }
  private glow(color: string, intensity: number) {
    const material = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity, roughness: .3 });
    this.materials.add(material); return material;
  }
  private geometry(key: string, make: () => THREE.BufferGeometry) {
    let geometry = this.geometries.get(key);
    if (!geometry) { geometry = make(); this.geometries.set(key, geometry); }
    return geometry;
  }
  private mesh(parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, position: readonly number[]) {
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(position[0], position[1], position[2]);
    mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }
  private box(parent: THREE.Object3D, size: readonly number[], position: readonly number[], material: THREE.Material, radius = 0) {
    const geometry = this.geometry(`box:${size.join(',')}:${radius}`, () => radius ? new RoundedBoxGeometry(size[0], size[1], size[2], 1, radius) : new THREE.BoxGeometry(size[0], size[1], size[2]));
    return this.mesh(parent, geometry, material, position);
  }
  private cylinder(parent: THREE.Object3D, radius: number, height: number, position: readonly number[], material: THREE.Material, axis: 'x' | 'y' | 'z' = 'y') {
    const mesh = this.mesh(parent, this.geometry(`cyl:${radius}:${height}`, () => new THREE.CylinderGeometry(radius, radius, height, 16)), material, position);
    if (axis === 'x') mesh.rotation.z = Math.PI / 2;
    if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    return mesh;
  }
  private sphere(parent: THREE.Object3D, radius: number, position: readonly number[], material: THREE.Material) {
    return this.mesh(parent, this.geometry(`sphere:${radius}`, () => new THREE.SphereGeometry(radius, 12, 8)), material, position);
  }
  private label(parent: THREE.Object3D, text: string, position: readonly number[], size: readonly number[], color: string, background: string) {
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128;
    const c = canvas.getContext('2d')!; c.fillStyle = background; c.fillRect(0, 0, 512, 128);
    c.fillStyle = color; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '600 40px "PingFang SC", sans-serif'; c.fillText(text, 256, 66, 480);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; this.textures.add(texture);
    const material = new THREE.MeshStandardMaterial({ map: texture, roughness: .68 }); this.materials.add(material);
    this.mesh(parent, this.geometry(`plane:${size.join(',')}`, () => new THREE.PlaneGeometry(size[0], size[1])), material, position);
  }
}
