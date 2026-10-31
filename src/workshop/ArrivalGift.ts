import * as THREE from 'three';
import { ARRIVAL_GIFT_IDS, type ArrivalGiftId, type PrintTask } from '../printing/PrintTask';
import { ARRIVAL_GIFTS, GiftProp } from './GiftProp';
import { GiftPackage } from './GiftPackage';

export interface GiftPresentation { taskId: string; nickname: string; giftId: ArrivalGiftId; name: string; blessing: string; remaining: number }
export const GIFT_ROOF_LIFT_SECONDS = 1.6;
export const GIFT_OPEN_SECONDS = .9;
export const GIFT_PRESENTATION_SECONDS = 6;
export const GIFT_ROOF_TOTAL_SECONDS = GIFT_ROOF_LIFT_SECONDS + GIFT_PRESENTATION_SECONDS;
type GiftPhase = 'idle' | 'cargo' | 'station' | 'rising' | 'opening' | 'displaying' | 'complete';
const smooth = (value: number) => { const p = Math.max(0, Math.min(1, value)); return p * p * (3 - 2 * p); };

/** A single boxed payload with a bounded, pauseable station-roof presentation. */
export class ArrivalGift {
  readonly root = new THREE.Group();
  private readonly package: GiftPackage;
  private readonly contents: GiftProp;
  private readonly roof: THREE.Vector3;
  private task: Omit<GiftPresentation, 'remaining'> | null = null;
  private message: GiftPresentation | null = null;
  private phase: GiftPhase = 'idle';
  private elapsed = 0;
  private disposed = false;

  constructor(parent: THREE.Object3D, roofPosition = { x: -3.2, y: 2.70, z: 2.95 }) {
    parent.add(this.root); this.root.name = '站顶开盒礼遇';
    this.roof = new THREE.Vector3(roofPosition.x, roofPosition.y, roofPosition.z);
    this.package = new GiftPackage(this.root);
    this.contents = new GiftProp(this.package.root);
    this.contents.root.scale.setScalar(.86); this.contents.root.position.y = this.package.contentHeight;
  }

  get presentation() { return this.message; }
  get completed() { return this.phase === 'idle' || this.phase === 'complete'; }
  get giftId() { return this.task?.giftId ?? null; }

  prepare(task: PrintTask) {
    this.reset();
    if (this.disposed || task.tier !== 4) return;
    // A missing legacy giftId resolves once, consistently across a reconnect.
    let hash = 2166136261;
    for (const char of task.taskId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    const giftId = task.giftId ?? ARRIVAL_GIFT_IDS[hash % ARRIVAL_GIFT_IDS.length];
    this.task = { taskId: task.taskId, nickname: task.nickname, giftId, ...ARRIVAL_GIFTS[giftId] };
    this.phase = 'cargo';
  }

  positionCargo(x: number, y: number, z: number, visible = true) {
    if (this.disposed || this.phase !== 'cargo') return;
    this.package.root.position.set(x, y, z);
    this.package.root.visible = visible;
    this.contents.show(null);
  }

  receiveAtStation() {
    if (this.disposed || !this.task || this.phase !== 'cargo') return false;
    this.package.root.visible = false; this.contents.show(null);
    this.phase = 'station'; this.elapsed = 0;
    return true;
  }

  startRoofPresentation() {
    if (this.disposed || !this.task || this.phase !== 'station') return false;
    this.phase = 'rising'; this.elapsed = 0;
    this.package.root.position.set(this.roof.x, this.roof.y - .80, this.roof.z);
    this.package.root.visible = true; this.package.setOpen(0); this.contents.show(null);
    return true;
  }

  update(deltaSeconds: number, paused: boolean) {
    if (this.disposed || paused || !this.task || this.phase !== 'rising' && this.phase !== 'opening' && this.phase !== 'displaying' ||
      !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    this.elapsed = Math.min(GIFT_ROOF_TOTAL_SECONDS, this.elapsed + Math.min(.1, deltaSeconds));
    if (this.elapsed + 1e-9 >= GIFT_ROOF_TOTAL_SECONDS) {
      this.elapsed = GIFT_ROOF_TOTAL_SECONDS;
      // One transition removes the contents, box and caption together. Nothing
      // is retained on a desk or on the roof after the six-second greeting.
      this.phase = 'complete'; this.message = null;
      this.package.root.visible = false; this.contents.show(null);
      return;
    }
    if (this.elapsed + 1e-9 < GIFT_ROOF_LIFT_SECONDS) {
      this.package.root.position.y = this.roof.y - .80 + .80 * smooth(this.elapsed / GIFT_ROOF_LIFT_SECONDS);
      return;
    }
    this.package.root.position.copy(this.roof);
    const revealedFor = Math.max(0, this.elapsed - GIFT_ROOF_LIFT_SECONDS);
    const opening = revealedFor + 1e-9 >= GIFT_OPEN_SECONDS ? 1 : revealedFor / GIFT_OPEN_SECONDS;
    this.phase = opening < 1 ? 'opening' : 'displaying';
    this.package.setOpen(opening);
    // Enable the content in the very same transition as the caption. The
    // opaque sides and lid continue to occlude it until the lid lifts.
    this.contents.show(this.task.giftId);
    this.contents.root.position.y = this.package.contentHeight;
    this.contents.root.scale.setScalar(.86 + .32 * smooth(opening));
    if (!this.message) this.message = { ...this.task, remaining: GIFT_PRESENTATION_SECONDS - revealedFor };
    else this.message.remaining = GIFT_PRESENTATION_SECONDS - revealedFor;
  }

  reset() {
    this.task = null; this.message = null; this.phase = 'idle'; this.elapsed = 0;
    this.package.root.visible = false; this.package.setOpen(0);
    this.contents.show(null); this.contents.root.scale.setScalar(.86); this.contents.root.position.y = this.package.contentHeight;
  }

  diagnostics() {
    return { giftId: this.giftId, displayedGiftId: this.contents.root.visible ? this.giftId : null,
      displayLimit: 1, presentation: this.presentation, completed: this.completed,
      phase: this.phase, packageVisible: this.package.root.visible, contentVisible: this.contents.root.visible,
      elapsed: this.elapsed, position: { x: this.package.root.position.x, y: this.package.root.position.y, z: this.package.root.position.z } };
  }

  dispose() {
    if (this.disposed) return;
    this.reset(); this.disposed = true; this.contents.dispose(); this.package.dispose(); this.root.removeFromParent();
  }
}
