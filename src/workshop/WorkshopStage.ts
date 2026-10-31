import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PrintSnapshot } from '../printing/PrintController';
import type { InteractionSnapshot } from '../interaction/InteractionController';
import { TrainSystem } from './TrainSystem';
import { RobotGiftSystem } from './RobotGiftSystem';
import { StationGate } from './StationGate';
import type { PrintTask } from '../printing/PrintTask';

export class WorkshopStage {
  readonly root = new THREE.Group();
  readonly train: TrainSystem;
  readonly robot: RobotGiftSystem;
  private readonly gate = new StationGate();
  private departurePending = false;
  private delivered = 0;
  private deliveredCallback: (() => void) | undefined;
  private expectedCompletedTrip: number | undefined;
  private preparationGeneration = 0;
  private readonly giftPosition = new THREE.Vector3();

  constructor(parent: THREE.Scene) {
    this.root.name = '轨道工坊'; parent.add(this.root);
    this.train = new TrainSystem(this.root);
    this.robot = new RobotGiftSystem(this.root);
    this.buildInterior();
  }

  async readyForPrint(task: PrintTask) {
    const generation = this.preparationGeneration;
    if (!await this.gate.wait(this.train.docked && !this.train.hasCargo) || generation !== this.preparationGeneration) return false;
    this.expectedCompletedTrip = undefined;
    this.train.prepare(task);
    return true;
  }

  deliver(card: THREE.Group, release: () => void) {
    if (this.train.load(card, release)) {
      this.expectedCompletedTrip = this.train.diagnostics().completedTrips + 1;
      this.departurePending = true; this.delivered++;
    } else {
      // A scene reset can invalidate a visual handoff; do not leak its texture.
      release();
    }
  }

  afterDelivery(callback: () => void) {
    // A missing card or failed handoff leaves an empty, docked train too. Only
    // a successful load may arm a completion for this particular round trip.
    if (this.expectedCompletedTrip !== undefined) this.deliveredCallback = callback;
  }

  update(dt: number, state: PrintSnapshot, feedback: InteractionSnapshot) {
    // The loading preparation waits for the train. Avoid a departing wagon
    // intersecting the gripper, including at the slowest printing speed.
    if (this.departurePending && this.train.readyToDepart && !state.paused &&
      (state.phase === 'returning' && state.phaseProgress >= 0.4 || state.phase !== 'returning' && state.phase !== 'ejecting')) {
      this.train.depart(); this.departurePending = false;
    }
    this.train.update(dt, state.paused);
    this.gate.update(this.train.docked && !this.train.hasCargo);
    this.robot.update(dt, state, feedback);
    // The train owns this clock: the assistant only loads once the gift wagon
    // has actually reached the right-side bay and remains stationary.
    if (this.train.giftLoadingElapsed >= 0) {
      this.robot.applyLoadingVisit(this.train.giftLoadingElapsed);
      this.robot.getLoadingGiftPosition(this.giftPosition);
      this.train.carryLoadingGift(this.giftPosition);
    }
    if (this.deliveredCallback && this.expectedCompletedTrip !== undefined && !state.paused &&
      !this.departurePending && this.train.docked && !this.train.hasCargo &&
      this.train.diagnostics().completedTrips >= this.expectedCompletedTrip) {
      const callback = this.deliveredCallback;
      this.deliveredCallback = undefined; this.expectedCompletedTrip = undefined; callback();
    }
  }

  reset() { this.preparationGeneration++; this.gate.reset(); this.deliveredCallback = undefined; this.expectedCompletedTrip = undefined; this.departurePending = false; this.delivered = 0; this.train.reset(); this.robot.reset(); }
  diagnostics() { return { ...this.train.diagnostics(), delivered: this.delivered, waitingForTrain: this.gate.waiting, robot: this.robot.diagnostics() }; }

  dispose() {
    this.reset(); this.train.dispose(); this.robot.dispose();
    const geometries = new Set<THREE.BufferGeometry>(); const materials = new Set<THREE.Material>(); const textures = new Set<THREE.Texture>();
    this.root.traverse(item => {
      if (!(item instanceof THREE.Mesh)) return;
      geometries.add(item.geometry);
      for (const material of Array.isArray(item.material) ? item.material : [item.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
      }
    });
    geometries.forEach(item => item.dispose()); materials.forEach(item => item.dispose()); textures.forEach(item => item.dispose());
    this.root.removeFromParent();
  }

  private buildInterior() {
    const green = new THREE.MeshStandardMaterial({ color: '#163e3a', metalness: .55, roughness: .36 });
    const gold = new THREE.MeshStandardMaterial({ color: '#b69754', metalness: .76, roughness: .29 });
    const cream = new THREE.MeshStandardMaterial({ color: '#dbd0b1', roughness: .74 });
    const light = new THREE.MeshStandardMaterial({ color: '#ffe7b1', emissive: '#ffc76b', emissiveIntensity: 1.5 });
    const box = new THREE.BoxGeometry(1, 1, 1);
    const makeBox = (size: number[], pos: number[], material: THREE.Material) => {
      const mesh = new THREE.Mesh(box, material); mesh.scale.set(size[0], size[1], size[2]); mesh.position.set(pos[0], pos[1], pos[2]); mesh.castShadow = mesh.receiveShadow = true; this.root.add(mesh); return mesh;
    };
    // A real wall panel gives the smaller machinery an architectural frame.
    makeBox([8.4, 5.7, .16], [0, 2.85, -3.6], green);
    makeBox([8.05, 5.36, .035], [0, 2.84, -3.5], cream);
    for (const x of [-3.94, 3.94]) makeBox([.035, 5.32, .05], [x, 2.85, -3.46], gold);
    for (const y of [.2, 5.5]) makeBox([8.0, .035, .05], [0, y, -3.46], gold);
    const sign = new THREE.Mesh(new RoundedBoxGeometry(5.7, .78, .16, 2, .06), green); sign.position.set(0, 4.98, -3.34); this.root.add(sign);
    this.label('印 象 工 坊', '轨 道 车 间  /  01', 4.8, .64, [0, 5.0, -3.245]);
    // Ribbed warm fixtures, with emissive lenses instead of extra shadow maps.
    const shadeGeometry = new THREE.CylinderGeometry(.14, .27, .18, 24);
    const bulbGeometry = new THREE.SphereGeometry(.1, 12, 8);
    for (const x of [-3.4, 3.4]) {
      makeBox([.08, .46, .09], [x, 4.53, -3.18], gold);
      const shade = new THREE.Mesh(shadeGeometry, green); shade.position.set(x, 4.3, -3.15); this.root.add(shade);
      const bulb = new THREE.Mesh(bulbGeometry, light); bulb.position.set(x, 4.21, -3.15); this.root.add(bulb);
      const lamp = new THREE.PointLight('#ffda95', 3.5, 4, 2); lamp.position.set(x, 4.05, -2.95); this.root.add(lamp);
    }
    for (const x of [-2.1, 2.1]) makeBox([.04, .16, .22], [x, 4.2, -3.35], gold);
    // Shallow service panels remain behind the printer instead of obscuring it.
    for (let i = 0; i < 5; i++) makeBox([.28, .018, .035], [3.25, 2.5 + i * .12, -3.43], green);
  }

  private label(title: string, subtitle: string, width: number, height: number, position: number[]) {
    const canvas = document.createElement('canvas'); canvas.width = 1024; canvas.height = 192;
    const c = canvas.getContext('2d')!; c.fillStyle = '#163e3a'; c.fillRect(0, 0, 1024, 192);
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#f2deb1'; c.font = '600 77px "PingFang SC",sans-serif'; c.fillText(title, 512, 67, 960);
    c.fillStyle = '#b8c7b9'; c.font = '25px "PingFang SC",sans-serif'; c.fillText(subtitle, 512, 150, 960);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshStandardMaterial({ map: texture, roughness: .65 }));
    plane.position.set(position[0], position[1], position[2]); this.root.add(plane);
  }
}
