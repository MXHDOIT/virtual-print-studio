import type { InteractionKind } from '../backend/protocol';
import type { InteractionSnapshot } from '../interaction/InteractionController';

export type RobotGiftKind = Exclude<InteractionKind, 'like'>;
export const ROBOT_DURATIONS = Object.freeze({ sparkle: 3.4, halo: 7.2, celebration: 7.2 });
export interface RobotAction {
  kind: RobotGiftKind;
  elapsed: number;
  count: number;
  nickname: string;
  merged: boolean;
}

/** One reusable mechanical performance, with at most one waiting entry per kind. */
export class RobotMotion {
  private active: RobotAction | null = null;
  private waiting: RobotAction[] = [];
  private previous = new Map<InteractionKind, { elapsed: number; count: number }>();
  private likes = 0;
  private gifts = 0;
  private likeRemaining = 0;
  private processed = 0;
  private coalesced = 0;

  observe(feedback: InteractionSnapshot) {
    if (feedback.likes < this.likes || feedback.gifts < this.gifts) this.reset();
    this.likes = feedback.likes; this.gifts = feedback.gifts;
    const present = new Set<InteractionKind>();
    for (const effect of feedback.effects) {
      present.add(effect.kind);
      const prior = this.previous.get(effect.kind);
      const arrived = !prior || effect.elapsed + 1e-8 < prior.elapsed || effect.count > prior.count;
      this.previous.set(effect.kind, { elapsed: effect.elapsed, count: effect.count });
      if (!arrived) continue;
      if (effect.kind === 'like') { this.likeRemaining = 2; continue; }
      const delta = prior && effect.count > prior.count && effect.merged ? effect.count - prior.count : effect.count;
      const action: RobotAction = { kind: effect.kind, elapsed: 0, count: Math.max(1, delta), nickname: effect.nickname, merged: effect.merged };
      const matching = this.active?.kind === action.kind ? this.active : this.waiting.find(item => item.kind === action.kind);
      if (matching) {
        matching.count += action.count; matching.nickname = ''; matching.merged = true;
        this.coalesced++;
      } else if (!this.active) this.active = action;
      else if (this.waiting.length < 3) this.waiting.push(action);
    }
    for (const kind of this.previous.keys()) if (!present.has(kind)) this.previous.delete(kind);
  }

  update(deltaSeconds: number) {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const dt = Math.min(deltaSeconds, .1);
    this.likeRemaining = Math.max(0, this.likeRemaining - dt);
    if (!this.active) return;
    this.active.elapsed += dt;
    if (this.active.elapsed + 1e-8 >= ROBOT_DURATIONS[this.active.kind]) {
      this.processed++;
      this.active = this.waiting.shift() ?? null;
    }
  }

  get snapshot() {
    return { active: this.active ? { ...this.active } : null, waiting: this.waiting.map(item => ({ ...item })),
      likes: this.likes, likeRemaining: this.likeRemaining, processed: this.processed, coalesced: this.coalesced };
  }

  reset() {
    this.active = null; this.waiting = []; this.previous.clear();
    this.likes = this.gifts = this.likeRemaining = this.processed = this.coalesced = 0;
  }
}

export function smoothStep(from: number, to: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Single staged trajectory; all coordinates are normalized and remain continuous. */
export function deliveryPose(elapsed: number) {
  const arrive = smoothStep(.45, 2.05, elapsed);
  const depart = smoothStep(5.15, 6.95, elapsed);
  const atStation = arrive * (1 - depart);
  const lid = smoothStep(2.15, 2.65, elapsed) * (1 - smoothStep(4.65, 5.05, elapsed));
  const door = smoothStep(0, .42, elapsed) * (1 - smoothStep(6.95, 7.2, elapsed));
  return { atStation, lid, door, present: smoothStep(2.45, 2.95, elapsed) * (1 - smoothStep(4.45, 4.85, elapsed)) };
}
