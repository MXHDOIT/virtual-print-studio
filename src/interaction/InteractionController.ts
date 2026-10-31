import type { InteractionKind, InteractionState } from '../backend/protocol';

export const INTERACTION_KINDS: readonly InteractionKind[] = ['like', 'sparkle', 'halo', 'celebration'];
export const INTERACTION_RULES = Object.freeze({
  like: { label: '点赞 · 灯带呼吸', seconds: 2 },
  sparkle: { label: '仙女棒 · 文字致谢', seconds: 4 },
  halo: { label: '甜甜圈 · 金色圆环', seconds: 1 },
  celebration: { label: '爱的爆炸 · 金色绽放', seconds: 3 },
});

export interface InteractionEffect {
  kind: InteractionKind;
  elapsed: number;
  remaining: number;
  count: number;
  merged: boolean;
  nickname: string;
  source: 'mock' | 'live';
}
export interface InteractionSnapshot {
  likes: number;
  gifts: number;
  effects: ReadonlyArray<Readonly<InteractionEffect>>;
  notice?: Readonly<Omit<InteractionEffect, 'elapsed'>>;
}

/** Bounded decorative feedback, independent from printer speed, queue and score. */
export class InteractionController {
  private epoch: string | null = null;
  private revision = -1;
  private totals: Record<InteractionKind, number> = { like: 0, sparkle: 0, halo: 0, celebration: 0 };
  private likes = 0;
  private gifts = 0;
  private effects = new Map<InteractionKind, InteractionEffect>();
  private notice?: Omit<InteractionEffect, 'elapsed'>;

  sync(epoch: string, state?: InteractionState) {
    if (epoch !== this.epoch) {
      this.reset(); this.epoch = epoch;
      if (state) this.baseline(state);
      return;
    }
    if (!state || state.revision <= this.revision) return;
    if (this.revision < 0) { this.baseline(state); return; }
    for (const kind of INTERACTION_KINDS) {
      const channel = state.channels[kind];
      const delta = channel.total - this.totals[kind];
      if (delta > 0) {
        const active = this.effects.get(kind);
        const count = (active?.count ?? 0) + delta;
        // A retained effect or a skipped push contains more than the latest event.
        const merged = !!active || delta > channel.count;
        const nickname = merged ? '' : channel.nickname;
        this.effects.delete(kind); // Keep the most recent feedback last for the caption.
        this.effects.set(kind, { kind, elapsed: 0, remaining: INTERACTION_RULES[kind].seconds,
          count, merged, nickname, source: channel.source });
        this.notice = { kind, remaining: 4, count, merged, nickname, source: channel.source };
      } else if (delta < 0) {
        this.effects.delete(kind);
        if (this.notice?.kind === kind) this.notice = undefined;
      }
      this.totals[kind] = channel.total;
    }
    this.revision = state.revision; this.likes = state.likes; this.gifts = state.gifts;
  }

  update(deltaSeconds: number) {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const dt = Math.min(deltaSeconds, .1);
    for (const [kind, effect] of this.effects) {
      effect.elapsed += dt; effect.remaining = Math.max(0, effect.remaining - dt);
      if (effect.remaining <= 1e-9) this.effects.delete(kind);
    }
    if (this.notice) {
      this.notice.remaining -= dt;
      if (this.notice.remaining <= 1e-9) this.notice = undefined;
    }
  }

  get snapshot(): InteractionSnapshot {
    return { likes: this.likes, gifts: this.gifts, effects: [...this.effects.values()].map(effect => ({ ...effect })),
      notice: this.notice ? { ...this.notice } : undefined };
  }

  reset() { this.revision = -1; this.likes = 0; this.gifts = 0; this.effects.clear(); this.notice = undefined; this.totals = { like: 0, sparkle: 0, halo: 0, celebration: 0 }; }

  private baseline(state: InteractionState) {
    this.revision = state.revision; this.likes = state.likes; this.gifts = state.gifts;
    for (const kind of INTERACTION_KINDS) this.totals[kind] = state.channels[kind].total;
  }
}
