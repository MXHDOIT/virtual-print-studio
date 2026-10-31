import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const BED_Y = 0.6;
export const STANDEE_SCALE = 0.85;
export const GRIP_HEIGHT = 1.8 * STANDEE_SCALE;
export const CROWN_BUILD_HEIGHT = 2.16;
export const CROWN_GRIP_HEIGHT = 2.14 * STANDEE_SCALE;
export const STATUS_SCREEN_X = -2.0;
export const CARD_WIDTH = 1.65;
export const CARD_LENGTH = 2.25;
export const CARD_Z = 0;
// These shared constants are heights: the reference printer builds upward.
export const SCAN_START = BED_Y + 0.1;
export const SCAN_END = BED_Y + 1.85 * STANDEE_SCALE;
export const TRANSFER_PHASES = Object.freeze({
  approached: 0.18, clamped: 0.23, liftStart: 0.26, raised: 0.38,
  traversed: 0.78, landed: 0.90, settled: 0.94,
});
export const ARM_UPPER_LENGTH = 2.6;
export const ARM_LOWER_LENGTH = 2.5;
export function smoothTransfer(t: number) { const v = Math.max(0, Math.min(1, t)); return v * v * v * (v * (v * 6 - 15) + 10); }

/** Shared card-base trajectory: lift, a continuous screen-clearing arc, then a settled landing. */
export function transferPosition(progress: number): { x: number; y: number; z: number } {
  const p = Math.max(0, Math.min(1, progress));
  const stage = TRANSFER_PHASES;
  const liftY = BED_Y + 0.48;
  if (p <= stage.liftStart) return { x: 0, y: BED_Y, z: 0 };
  if (p <= stage.raised) return { x: 0, y: BED_Y + smoothTransfer((p - stage.liftStart) / (stage.raised - stage.liftStart)) * 0.48, z: 0 };
  if (p <= stage.traversed) {
    const t = smoothTransfer((p - stage.raised) / (stage.traversed - stage.raised));
    const u = 1 - t;
    // Delay the leftward turn until the rear edge has cleared the tilted status screen.
    // A single Bezier arc avoids the previous stop-and-turn in mid-air.
    return { x: -2 * t * t * t, y: liftY + Math.sin(Math.PI * t) * 0.08,
      z: 3 * u * u * t * 1.9 + 3 * u * t * t * 3.35 + t * t * t * 3.35 };
  }
  if (p <= stage.landed) return { x: -2, y: THREE.MathUtils.lerp(liftY, 0.34,
    smoothTransfer((p - stage.traversed) / (stage.landed - stage.traversed))), z: 3.35 };
  return { x: -2, y: 0.34, z: 3.35 };
}

/** Finger motion stays closed throughout the lift and opens only after the card is supported. */
export function transferGripOpening(progress: number, scale = 1, crowned = false) {
  const open = 0.17 * scale;
  const closed = crowned ? .029 + .045 * STANDEE_SCALE * scale : 0.055 * scale;
  if (progress < 0 || progress > 1) return open;
  const stage = TRANSFER_PHASES;
  if (progress < stage.approached) return open;
  if (progress < stage.clamped) return THREE.MathUtils.lerp(open, closed,
    smoothTransfer((progress - stage.approached) / (stage.clamped - stage.approached)));
  if (progress <= stage.settled) return closed;
  return THREE.MathUtils.lerp(closed, open, smoothTransfer((progress - stage.settled) / (1 - stage.settled)));
}
export const ARM_PARKING_POINT = Object.freeze({ x: -2.95, y: 1.23, z: 2.2 });
/** Grip target shared with motion validation; the jaws remain above the standee's top. */
export function armGripPosition(progress: number, scale = 1, crowned = false): { x: number; y: number; z: number } {
  const park = ARM_PARKING_POINT;
  const height = (crowned ? CROWN_GRIP_HEIGHT : GRIP_HEIGHT) * scale;
  const depth = crowned ? .07 * STANDEE_SCALE * scale : 0;
  if (progress < 0) return { ...park };
  if (progress > 1) {
    const returning = Math.min(1, progress - 1);
    if (returning <= 0.22) return { x: -2, y: 0.34 + height + 0.26 * smoothTransfer(returning / 0.22), z: 3.35 + depth };
    const t = smoothTransfer((returning - 0.22) / 0.78);
    return { x: THREE.MathUtils.lerp(-2, park.x, t), y: THREE.MathUtils.lerp(0.6 + height, park.y, t), z: THREE.MathUtils.lerp(3.35 + depth, park.z, t) };
  }
  const base = transferPosition(progress);
  const t = smoothTransfer(progress / TRANSFER_PHASES.approached);
  return { x: THREE.MathUtils.lerp(park.x, base.x, t), y: THREE.MathUtils.lerp(park.y, base.y + height, t), z: THREE.MathUtils.lerp(park.z, base.z + depth, t) };
}

interface FlexibleTube { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>; radius: number; offset: number; harness: boolean; }

/** Built once: only joint transforms and retained hose buffers change while running. */
export class PrinterModel {
  readonly root = new THREE.Group();
  readonly conveyor = new THREE.Group();
  readonly gantry = new THREE.Group();
  readonly head = new THREE.Group();
  readonly statusLight: THREE.Mesh;
  private readonly geometryCache = new Map<string, THREE.BufferGeometry>();
  private readonly hoses: FlexibleTube[] = [];
  private readonly metal = new THREE.MeshStandardMaterial({ color: '#171b1d', metalness: 0.73, roughness: 0.43 });
  private readonly edge = new THREE.MeshStandardMaterial({ color: '#4a5053', metalness: 0.86, roughness: 0.35 });
  private readonly black = new THREE.MeshStandardMaterial({ color: '#141719', roughness: 0.76, metalness: 0.04 });
  private readonly silver = new THREE.MeshStandardMaterial({ color: '#b8bec0', metalness: 0.97, roughness: 0.24 });
  private readonly blue = new THREE.MeshStandardMaterial({ color: '#11538c', metalness: 0.13, roughness: 0.52 });
  private readonly brass = new THREE.MeshStandardMaterial({ color: '#bda367', metalness: 0.85, roughness: 0.29 });
  private readonly rubber = new THREE.MeshStandardMaterial({ color: '#121516', roughness: 0.95 });
  private readonly lightMaterial = new THREE.MeshStandardMaterial({ color: '#e6f0d1', emissive: '#d6efa3', emissiveIntensity: 0.7, roughness: 0.4 });
  private readonly upperArm = new THREE.Group();
  private readonly lowerArm = new THREE.Group();
  private readonly shoulder = new THREE.Group();
  private readonly elbow = new THREE.Group();
  private readonly wrist = new THREE.Group();
  private readonly gripper = new THREE.Group();
  private gripRail!: THREE.Mesh;
  private readonly fingers: THREE.Group[] = [];
  private readonly basePoint = new THREE.Vector3(-3.1, 0.63, 1.9);
  private readonly parkedBend = new THREE.Vector3(-0.4, 0.45, -1).normalize();
  private readonly bend = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly elbowPoint = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly perpendicular = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly segment = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private statusCanvas!: HTMLCanvasElement;
  private statusTexture!: THREE.CanvasTexture;
  private statusWaiting = -1;
  private statusCompleted = -1;
  private lastHeadX = Number.NaN;
  private lastHeadY = Number.NaN;

  constructor() {
    this.buildBase(); this.buildPortal(); this.buildGantry();
    this.statusLight = this.box(this.head, [0.11, 0.025, 0.025], [0.21, 0.83, 0.24], this.lightMaterial, 0.008);
    this.buildSpools(); this.buildConveyor(); this.buildArm(); this.buildStatusScreen();
    this.setHead(-1.9, 3.3, false); this.setTransfer(-1);
  }

  /** printY is the nozzle tip's world height; head-local nozzle tip is (0,0,0). */
  setHead(x: number, printY: number, active: boolean) {
    this.head.position.x = Math.max(-2.0, Math.min(2.0, x));
    this.gantry.position.y = Math.max(0.64, Math.min(3.9, printY));
    this.lightMaterial.emissiveIntensity = active ? 1.4 : 0.25;
    if (this.lastHeadX === this.head.position.x && this.lastHeadY === this.gantry.position.y) return;
    this.lastHeadX = this.head.position.x; this.lastHeadY = this.gantry.position.y;
    for (const hose of this.hoses) this.updateHose(hose, this.head.position.x, this.gantry.position.y);
  }

  /** -1 parks; 0..1 grips and transfers; 1..2 retracts clear before folding home. */
  setTransfer(progress: number, scale = 1, crowned = false) {
    const grip = armGripPosition(progress, scale, crowned);
    this.target.set(grip.x, grip.y, grip.z);
    let workingBend = progress < 0 ? 0 : smoothTransfer(progress / TRANSFER_PHASES.approached);
    if (progress > 1) workingBend = 1 - smoothTransfer((progress - 1.22) / 0.78);
    const upperLength = ARM_UPPER_LENGTH; const lowerLength = ARM_LOWER_LENGTH;
    this.direction.subVectors(this.target, this.basePoint);
    const distance = Math.max(0.1, Math.min(upperLength + lowerLength - 0.001, this.direction.length()));
    this.direction.normalize();
    const along = (upperLength * upperLength - lowerLength * lowerLength + distance * distance) / (2 * distance);
    const rise = Math.sqrt(Math.max(0, upperLength * upperLength - along * along));
    this.bend.copy(this.parkedBend).lerp(this.up, workingBend);
    this.perpendicular.copy(this.bend).addScaledVector(this.direction, -this.bend.dot(this.direction)).normalize();
    this.elbowPoint.copy(this.basePoint).addScaledVector(this.direction, along).addScaledVector(this.perpendicular, rise);
    this.placeLink(this.upperArm, this.basePoint, this.elbowPoint);
    this.placeLink(this.lowerArm, this.elbowPoint, this.target);
    this.normal.crossVectors(this.direction, this.perpendicular).normalize();
    for (const joint of [this.shoulder, this.elbow, this.wrist]) joint.quaternion.setFromUnitVectors(this.up, this.normal);
    this.shoulder.position.copy(this.basePoint); this.elbow.position.copy(this.elbowPoint); this.wrist.position.copy(this.target);
    this.gripper.position.copy(this.target);
    const opening = transferGripOpening(progress, scale, crowned);
    this.gripRail.scale.y = Math.max(1, scale);
    this.fingers[0].position.z = -opening; this.fingers[1].position.z = opening;
  }

  /** Called by the controller presentation layer; unchanged values never upload a texture. */
  updateStatus(waiting: number, completed: number) {
    const nextWaiting = Math.max(0, Math.floor(waiting));
    const nextCompleted = Math.max(0, Math.floor(completed));
    if (nextWaiting === this.statusWaiting && nextCompleted === this.statusCompleted) return;
    this.statusWaiting = nextWaiting; this.statusCompleted = nextCompleted;
    const c = this.statusCanvas.getContext('2d')!;
    c.fillStyle = '#111b1b'; c.fillRect(0, 0, 512, 320);
    c.fillStyle = '#cedbd2'; c.font = '500 29px "PingFang SC", sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText('等待打印', 32, 86); c.fillText('已完成', 32, 220);
    c.strokeStyle = '#2b3733'; c.lineWidth = 2; c.beginPath(); c.moveTo(32, 153); c.lineTo(480, 153); c.stroke();
    c.textAlign = 'right'; c.fillStyle = '#f0f2d7';
    for (const [value, y] of [[nextWaiting, 87], [nextCompleted, 222]]) {
      const text = String(value); c.font = `600 ${Math.min(75, 240 / text.length)}px monospace`; c.fillText(text, 480, y);
    }
    this.statusTexture.needsUpdate = true;
  }

  private buildBase() {
    const r = this.root;
    for (const x of [-2.3, 2.3]) for (const z of [-1.6, 1.4]) {
      this.box(r, [0.52, 0.1, 0.58], [x, 0.055, z], this.rubber, 0.04);
      this.rod(r, 0.115, 0.16, [x, 0.17, z], 'y', this.black);
    }
    this.box(r, [5.4, 0.32, 3.8], [0, 0.31, -0.1], this.metal, 0.065);
    this.box(r, [5.18, 0.055, 3.59], [0, 0.5, -0.1], this.black, 0.035);
    this.box(r, [4.45, 0.08, 2.95], [0, BED_Y - 0.04, 0.08], new THREE.MeshStandardMaterial({ color: '#333936', metalness: 0.55, roughness: 0.6 }), 0.025);
    this.box(r, [3.0, 0.004, 2.35], [0, BED_Y + 0.003, 0.08], new THREE.MeshStandardMaterial({ color: '#343b35', metalness: 0.2, roughness: 0.83 }), 0.008);
    for (const x of [-1.42, 1.42]) for (const z of [-0.99, 1.15]) {
      this.box(r, [0.21, 0.003, 0.015], [x + (x > 0 ? -0.1 : 0.1), BED_Y + 0.006, z], this.silver, 0);
      this.box(r, [0.015, 0.003, 0.2], [x, BED_Y + 0.006, z + (z > 0 ? -0.09 : 0.09)], this.silver, 0);
    }
    for (const x of [-2.08, 2.08]) for (const z of [-1.27, 1.42]) this.bolt(r, x, BED_Y + 0.003, z);
    for (let i = 0; i < 18; i++) this.box(r, [0.055, 0.1, 0.014], [-1.85 + i * 0.22, 0.3, 1.808], this.black, 0.009);
    this.label(r, '印 象 工 坊 / PERSONAL PRINT', [0, 0.43, 1.815], [2.25, 0.1], '#b3bbab', '#252c25');
    for (const x of [-2.45, 2.45]) {
      this.box(r, [0.6, 0.12, 0.75], [x, 0.54, -1.1], this.blue, 0.018);
      for (const z of [-1.35, -0.85]) this.bolt(r, x, 0.607, z);
      this.box(r, [0.46, 0.47, 0.46], [x, 0.7, -1.66], this.black, 0.025);
      this.box(r, [0.47, 0.08, 0.47], [x, 0.97, -1.66], this.silver, 0.012);
    }
  }

  private buildPortal() {
    const r = this.root;
    for (const x of [-2.45, 2.45]) {
      this.extrusion(r, [0.29, 5.0, 0.31], [x, 3.1, -1.1]);
      this.rod(r, 0.035, 4.66, [x - Math.sign(x) * 0.11, 3.1, -0.88], 'y', this.silver);
      this.box(r, [0.46, 0.3, 0.075], [x, 5.48, -0.91], this.black, 0.015);
      for (const y of [5.39, 5.57]) this.frontBolt(r, x, y, -0.86);
      const brace = this.box(r, [0.15, 0.74, 0.15], [x, 0.85, -1.45], this.edge, 0.013); brace.rotation.x = -0.65;
    }
    this.extrusion(r, [5.2, 0.27, 0.31], [0, 5.58, -1.1]);
    this.label(r, 'PERSONAL PRINT · 01', [0, 5.58, -0.938], [2.4, 0.115], '#b8c0b0', '#242b25');
    this.box(r, [0.45, 0.14, 0.5], [-2.28, 5.79, -1.1], this.black, 0.025);
  }

  private buildGantry() {
    const g = this.gantry; this.root.add(g);
    for (const x of [-2.45, 2.45]) {
      this.box(g, [0.5, 0.57, 0.42], [x, 0.72, -1.02], this.blue, 0.025);
      this.box(g, [0.47, 0.12, 0.76], [x, 0.68, -0.72], this.blue, 0.016);
      for (const offset of [-0.14, 0.14]) for (const y of [0.55, 0.9]) this.frontBolt(g, x + offset, y, -0.797);
      for (const y of [0.54, 0.91]) this.rod(g, 0.1, 0.09, [x + Math.sign(x) * 0.2, y, -1.14], 'z', this.black);
    }
    this.box(g, [4.85, 0.28, 0.23], [0, 0.72, -0.69], this.edge, 0.01);
    this.box(g, [4.6, 0.08, 0.012], [0, 0.72, -0.564], this.black, 0.003);
    for (const y of [0.6, 0.84]) this.rod(g, 0.037, 4.68, [0, y, -0.47], 'x', this.silver);
    for (let i = 0; i < 14; i++) this.frontBolt(g, -2.15 + i * 0.33, 0.72, -0.553, 0.018);
    this.box(g, [0.38, 0.43, 0.42], [-2.06, 0.73, -0.9], this.black, 0.02);
    g.add(this.head);
    this.box(this.head, [0.71, 0.53, 0.16], [0, 0.73, -0.42], this.edge, 0.018);
    this.box(this.head, [0.68, 0.28, 0.63], [0, 0.85, -0.13], this.blue, 0.025);
    this.box(this.head, [0.62, 0.52, 0.54], [0, 0.48, -0.02], this.black, 0.028);
    this.box(this.head, [0.57, 0.5, 0.035], [0, 0.48, 0.265], this.metal, 0.018);
    for (const x of [-0.23, 0.23]) for (const y of [0.28, 0.69]) this.frontBolt(this.head, x, y, 0.29, 0.022);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.013, 8, 32), this.silver);
    ring.position.set(0, 0.49, 0.3); ring.castShadow = true; this.head.add(ring);
    this.rod(this.head, 0.17, 0.016, [0, 0.49, 0.285], 'z', this.rubber);
    for (let i = 0; i < 7; i++) {
      const angle = i / 7 * Math.PI * 2;
      const blade = this.box(this.head, [0.12, 0.04, 0.019], [Math.cos(angle) * 0.092, 0.49 + Math.sin(angle) * 0.092, 0.309], this.black, 0.01); blade.rotation.z = angle + 0.5;
    }
    this.rod(this.head, 0.049, 0.03, [0, 0.49, 0.318], 'z', this.black);
    for (let i = 0; i < 4; i++) this.box(this.head, [0.36, 0.022, 0.31], [0, 0.19 + i * 0.034, -0.025], this.silver, 0.005);
    this.rod(this.head, 0.073, 0.1, [0, 0.14, 0], 'y', this.brass);
    const nozzle = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.11, 12), this.brass);
    nozzle.rotation.x = Math.PI; nozzle.position.set(0, 0.055, 0); nozzle.castShadow = true; this.head.add(nozzle);
    for (const x of [-0.17, -0.05, 0.07, 0.19]) this.rod(this.head, 0.035, 0.13, [x, 1.06, -0.16], 'y', this.brass);
    this.label(this.head, '印象', [0, 0.85, 0.19], [0.28, 0.08], '#deebdf', '#195f91');
  }

  private buildSpools() {
    const r = this.root;
    this.box(r, [0.25, 0.5, 0.35], [-2.66, 4.06, -1.1], this.metal, 0.025);
    this.rod(r, 0.074, 1.27, [-3.14, 4.1, -1.1], 'x', this.silver);
    const colors = ['#252b28', '#c63f4f', '#d1b344', '#2997bf'];
    const winding = this.createFilamentWinding();
    colors.forEach((color, index) => {
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.59, metalness: 0.02, bumpMap: winding, bumpScale: 0.0035 });
      const hoseMaterial = new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.02 });
      const x = -2.83 - index * 0.245;
      this.rod(r, 0.48, 0.18, [x, 4.1, -1.1], 'x', material);
      for (const offset of [-0.105, 0.105]) {
        this.rod(r, 0.56, 0.022, [x + offset, 4.1, -1.1], 'x', this.black);
        this.rod(r, 0.16, 0.029, [x + offset * 1.1, 4.1, -1.1], 'x', this.edge);
      }
      this.hoses.push(this.flexibleTube(hoseMaterial, 0.014, index, false));
    });
    this.hoses.push(this.flexibleTube(this.rubber, 0.042, 0, true));
  }

  /** One shared, static height map: fine helical strands around the spool's cylinder. */
  private createFilamentWinding() {
    const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 256;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      // Cylinder side UVs run around the circumference horizontally and along its axle vertically.
      const phase = (y / canvas.height * 18 + x / canvas.width) * Math.PI * 2;
      const gray = Math.round(128 + Math.cos(phase) * 38 + Math.cos(x * 0.83 + y * 0.41) * 2);
      const index = (y * canvas.width + x) * 4;
      image.data[index] = image.data[index + 1] = image.data[index + 2] = gray;
      image.data[index + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    return texture;
  }

  private buildConveyor() {
    const r = this.conveyor; this.root.add(r);
    for (const x of [-2.75, 2.75]) for (const z of [2.72, 3.98]) {
      this.rod(r, 0.065, 0.17, [x, 0.1, z], 'y', this.black);
      this.rod(r, 0.115, 0.045, [x, 0.028, z], 'y', this.rubber);
    }
    for (const z of [2.5, 4.2]) {
      this.box(r, [6.5, 0.2, 0.1], [0, 0.2, z], this.metal, 0.025);
      for (const x of [-3.06, -1.9, 0, 1.9, 3.06]) this.frontBolt(r, x, 0.2, z + 0.058, 0.024);
    }
    const belt = new THREE.MeshStandardMaterial({ color: '#30392e', roughness: 0.94, metalness: 0.08 });
    this.box(r, [6.08, 0.025, 1.59], [0, 0.322, 3.35], belt, 0.006);
    this.box(r, [6.08, 0.018, 1.59], [0, 0.062, 3.35], belt, 0.006);
    for (const x of [-3.06, 3.06]) {
      this.rod(r, 0.132, 1.62, [x, 0.19, 3.35], 'z', belt);
      this.rod(r, 0.07, 1.83, [x, 0.19, 3.35], 'z', this.silver);
      for (const z of [2.47, 4.23]) this.box(r, [0.31, 0.23, 0.11], [x, 0.19, z], this.blue, 0.018);
    }
    this.box(r, [0.55, 0.29, 0.42], [-3.03, 0.21, 2.18], this.black, 0.025);
    this.rod(r, 0.11, 0.2, [-3.06, 0.19, 2.45], 'z', this.silver);
    this.label(r, '印 象 · 传 送', [0, 0.2, 4.258], [1.3, 0.08], '#a3ad9d', '#252c25');
  }

  private buildArm() {
    const r = this.root;
    this.rod(r, 0.4, 0.07, [-3.1, 0.045, 1.9], 'y', this.rubber);
    this.rod(r, 0.36, 0.09, [-3.1, 0.12, 1.9], 'y', this.edge);
    for (const x of [-3.32, -2.88]) for (const z of [1.7, 2.1]) this.bolt(r, x, 0.17, z);
    this.rod(r, 0.29, 0.27, [-3.1, 0.29, 1.9], 'y', this.black);
    this.rod(r, 0.27, 0.09, [-3.1, 0.47, 1.9], 'y', this.blue);
    this.box(r, [0.4, 0.22, 0.35], [-3.1, 0.57, 1.9], this.black, 0.025);
    for (const joint of [this.shoulder, this.elbow, this.wrist]) {
      const radius = joint === this.wrist ? 0.13 : 0.2;
      this.rod(joint, radius, 0.3, [0, 0, 0], 'y', this.black);
      this.rod(joint, radius * 0.82, 0.315, [0, 0, 0], 'y', this.edge);
      this.rod(joint, radius * 0.45, 0.33, [0, 0, 0], 'y', this.blue);
      this.rod(joint, radius * 0.2, 0.342, [0, 0, 0], 'y', this.silver);
      r.add(joint);
    }
    for (const [link, length] of [[this.upperArm, ARM_UPPER_LENGTH], [this.lowerArm, ARM_LOWER_LENGTH]] as const) {
      this.box(link, [0.19, length - 0.18, 0.12], [0, 0, -0.03], this.edge, 0.022);
      for (const x of [-0.1, 0.1]) this.box(link, [0.045, length - 0.1, 0.15], [x, 0, 0], this.silver, 0.012);
      this.box(link, [0.07, length - 0.36, 0.035], [0, 0, 0.05], this.black, 0.012);
      for (const y of [-length / 2 + 0.15, length / 2 - 0.15]) this.frontBolt(link, 0, y, 0.08, 0.028);
      r.add(link);
    }
    r.add(this.gripper);
    this.box(this.gripper, [0.32, 0.16, 0.33], [0, 0.11, 0], this.black, 0.018);
    this.box(this.gripper, [0.2, 0.05, 0.35], [0, 0.02, 0], this.edge, 0.009);
    this.gripRail = this.rod(this.gripper, 0.026, 0.37, [0, 0.02, 0], 'z', this.silver);
    this.box(this.gripper, [0.1, 0.075, 0.11], [0.2, 0.11, 0], this.blue, 0.012);
    for (const sign of [-1, 1]) {
      const finger = new THREE.Group(); finger.position.z = sign * 0.17;
      this.box(finger, [0.085, 0.23, 0.035], [0, -0.075, 0], this.silver, 0.007);
      this.box(finger, [0.09, 0.085, 0.012], [0, -0.12, -sign * 0.023], this.rubber, 0.005);
      this.box(finger, [0.125, 0.06, 0.06], [0, 0.015, 0], this.edge, 0.009);
      this.gripper.add(finger); this.fingers.push(finger);
    }
  }

  private buildStatusScreen() {
    const panel = new THREE.Group(); panel.position.set(STATUS_SCREEN_X, 1.18, 1.02); panel.rotation.x = -0.07; this.root.add(panel);
    this.box(this.root, [0.56, 0.055, 0.48], [STATUS_SCREEN_X, BED_Y + 0.04, 0.98], this.black, 0.025);
    this.box(this.root, [0.13, 0.42, 0.13], [STATUS_SCREEN_X, 0.84, 0.96], this.edge, 0.018);
    this.box(panel, [1.3, 0.87, 0.11], [0, 0, 0], this.black, 0.045);
    this.statusCanvas = document.createElement('canvas'); this.statusCanvas.width = 512; this.statusCanvas.height = 320;
    this.statusTexture = new THREE.CanvasTexture(this.statusCanvas); this.statusTexture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.MeshStandardMaterial({ map: this.statusTexture, roughness: 0.4, emissive: '#9aa99b', emissiveMap: this.statusTexture, emissiveIntensity: 0.3 });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.18, 0.73), material); screen.position.z = 0.06; panel.add(screen);
    this.updateStatus(0, 0);
  }

  private placeLink(link: THREE.Group, from: THREE.Vector3, to: THREE.Vector3) {
    this.segment.subVectors(to, from); link.position.copy(from).add(to).multiplyScalar(0.5);
    link.quaternion.setFromUnitVectors(this.up, this.segment.normalize());
  }

  private flexibleTube(material: THREE.MeshStandardMaterial, radius: number, offset: number, harness: boolean): FlexibleTube {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(33 * 6 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(33 * 6 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const indices: number[] = [];
    for (let i = 0; i < 32; i++) for (let side = 0; side < 6; side++) {
      const a = i * 6 + side; const b = i * 6 + (side + 1) % 6; indices.push(a, b, a + 6, b, b + 6, a + 6);
    }
    geometry.setIndex(indices); geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 3, -0.5), 8);
    const mesh = new THREE.Mesh(geometry, material); mesh.castShadow = true; this.root.add(mesh);
    return { mesh, radius, offset, harness };
  }

  private updateHose(hose: FlexibleTube, headX: number, headY: number) {
    const position = hose.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const normal = hose.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const index = hose.offset;
    const ax = hose.harness ? -2.27 : -2.83 - index * 0.245; const ay = hose.harness ? 5.81 : 4.56; const az = -1.1;
    const bx = hose.harness ? -1.3 : -3.25 + index * 0.12; const by = hose.harness ? 6.25 : 6.85 + index * 0.08; const bz = -0.94;
    const cx = headX + (hose.harness ? 0.62 : 0.2 + index * 0.03); const cy = hose.harness ? 5.6 : 6.5; const cz = -0.35;
    const dx = headX + (hose.harness ? 0.28 : -0.17 + index * 0.12); const dy = headY + (hose.harness ? 1.02 : 1.13); const dz = -0.16;
    for (let i = 0; i <= 32; i++) {
      const t = i / 32; const u = 1 - t;
      const px = u * u * u * ax + 3 * u * u * t * bx + 3 * u * t * t * cx + t * t * t * dx;
      const py = u * u * u * ay + 3 * u * u * t * by + 3 * u * t * t * cy + t * t * t * dy;
      const pz = u * u * u * az + 3 * u * u * t * bz + 3 * u * t * t * cz + t * t * t * dz;
      let tx = 3 * u * u * (bx - ax) + 6 * u * t * (cx - bx) + 3 * t * t * (dx - cx);
      let ty = 3 * u * u * (by - ay) + 6 * u * t * (cy - by) + 3 * t * t * (dy - cy);
      let tz = 3 * u * u * (bz - az) + 6 * u * t * (cz - bz) + 3 * t * t * (dz - cz);
      const length = Math.hypot(tx, ty, tz) || 1; tx /= length; ty /= length; tz /= length;
      const nLength = Math.hypot(tx, ty) || 1; const nx = ty / nLength; const ny = -tx / nLength;
      const qx = -tz * ny; const qy = tz * nx; const qz = tx * ny - ty * nx;
      for (let side = 0; side < 6; side++) {
        const angle = side / 6 * Math.PI * 2; const cos = Math.cos(angle); const sin = Math.sin(angle);
        const rx = nx * cos + qx * sin; const ry = ny * cos + qy * sin; const rz = qz * sin; const vertex = i * 6 + side;
        position.setXYZ(vertex, px + rx * hose.radius, py + ry * hose.radius, pz + rz * hose.radius); normal.setXYZ(vertex, rx, ry, rz);
      }
    }
    position.needsUpdate = true; normal.needsUpdate = true;
  }

  private box(parent: THREE.Group, size: number[], position: number[], material: THREE.Material, radius = 0.015) {
    const key = `box:${size.join(',')}:${radius}`;
    let geometry = this.geometryCache.get(key);
    if (!geometry) { geometry = radius ? new RoundedBoxGeometry(size[0], size[1], size[2], 1, Math.min(radius, Math.min(...size) / 3)) : new THREE.BoxGeometry(...size as [number, number, number]); this.geometryCache.set(key, geometry); }
    const mesh = new THREE.Mesh(geometry, material); mesh.position.set(...position as [number, number, number]); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }
  private extrusion(parent: THREE.Group, size: number[], position: number[]) {
    this.box(parent, size, position, this.metal);
    if (size[1] > size[0]) for (const offset of [-0.075, 0.075]) this.box(parent, [0.025, size[1] - 0.06, 0.009], [position[0] + offset, position[1], position[2] + size[2] / 2 + 0.002], this.black, 0.002);
    else this.box(parent, [size[0] - 0.08, 0.038, 0.009], [position[0], position[1], position[2] + size[2] / 2 + 0.002], this.black, 0.002);
  }
  private rod(parent: THREE.Group, radius: number, length: number, position: number[], axis: 'x' | 'y' | 'z', material: THREE.Material) {
    const key = `rod:${radius}:${length}`; let geometry = this.geometryCache.get(key);
    if (!geometry) { geometry = new THREE.CylinderGeometry(radius, radius, length, radius > 0.2 ? 32 : 16); this.geometryCache.set(key, geometry); }
    const mesh = new THREE.Mesh(geometry, material); if (axis === 'x') mesh.rotation.z = Math.PI / 2; if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    mesh.position.set(...position as [number, number, number]); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
  }
  private bolt(parent: THREE.Group, x: number, y: number, z: number) {
    this.rod(parent, 0.04, 0.014, [x, y, z], 'y', this.silver); this.box(parent, [0.042, 0.003, 0.009], [x, y + 0.008, z], this.black, 0.001);
  }
  private frontBolt(parent: THREE.Group, x: number, y: number, z: number, radius = 0.035) {
    this.rod(parent, radius, 0.014, [x, y, z], 'z', this.silver); this.box(parent, [radius * 1.3, 0.009, 0.003], [x, y, z + 0.008], this.black, 0.001);
  }
  private label(parent: THREE.Group, text: string, position: number[], size: number[], color: string, background: string) {
    const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 128; const context = canvas.getContext('2d')!;
    context.fillStyle = background; context.fillRect(0, 0, 1024, 128); context.fillStyle = color; context.font = '500 64px "PingFang SC", sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle'; context.fillText(text, 512, 68);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size[0], size[1]), new THREE.MeshStandardMaterial({ map: texture, roughness: 0.65, metalness: 0.3 })); mesh.position.set(...position as [number, number, number]); parent.add(mesh);
  }
}
