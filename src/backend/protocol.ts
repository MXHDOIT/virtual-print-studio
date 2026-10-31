import { validatePrintTask, type PrintTask } from '../printing/PrintTask';

export interface Job { task: PrintTask; priority: number; sequence: number; dispatchId: string }
export type InteractionKind = 'like' | 'sparkle' | 'halo' | 'celebration';
export interface InteractionChannel { sequence: number; total: number; nickname: string; source: 'mock' | 'live'; count: number }
export interface InteractionState {
  revision: number;
  likes: number;
  gifts: number;
  channels: Record<InteractionKind, InteractionChannel>;
}
export interface TierRules {
  commentKeyword: string;
  tier3Gift: { id: string; name: string };
  tier4Gift: { id: string; name: string };
}
export interface BackendState {
  epoch: string;
  revision: number;
  config: { paused: boolean; speed: number; maxWaiting: number; auto: boolean; interval: number };
  stats: { received: number; accepted: number; completed: number; rejected: number; duplicate: number; cleared: number };
  waiting: Job[];
  active: Job | null;
  workerOnline: boolean;
  progress: { phase: string; progress: number };
  users: { userId: string; nickname: string; accepted: number; completed: number }[];
  integration?: { douyinConfigured: boolean; keyword: string; roomConfigured: boolean; followSupported?: boolean };
  interactions?: InteractionState;
  rules?: TierRules;
}
export interface Completion {
  type: 'complete'; epoch: string; dispatchId: string; taskId: string; lease: string;
}
export type ServerMessage =
  | { type: 'state'; state: BackendState; lease: string }
  | { type: 'ack'; taskId: string; dispatchId: string; accepted: boolean }
  | { type: 'error'; code: string; message: string };

export function isBackendState(value: unknown): value is BackendState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<BackendState>;
  const count = (candidate: unknown) => Number.isSafeInteger(candidate) && (candidate as number) >= 0;
  const job = (candidate: Job | null | undefined, active = false) => !!candidate
    && typeof candidate.dispatchId === 'string' && (!active || candidate.dispatchId.length > 0)
    && count(candidate.sequence) && count(candidate.priority) && candidate.priority <= 10 && validatePrintTask(candidate.task);
  return typeof state.epoch === 'string' && state.epoch.length > 0 && count(state.revision)
    && !!state.config && typeof state.config.paused === 'boolean'
    && Number.isFinite(state.config.speed) && state.config.speed >= 0.25 && state.config.speed <= 3
    && count(state.config.maxWaiting) && state.config.maxWaiting >= 1 && state.config.maxWaiting <= 200
    && typeof state.config.auto === 'boolean' && Number.isFinite(state.config.interval) && state.config.interval >= 1 && state.config.interval <= 60
    && !!state.stats && ['received', 'accepted', 'completed', 'rejected', 'duplicate', 'cleared'].every(key => count(state.stats![key as keyof BackendState['stats']]))
    && Array.isArray(state.waiting) && state.waiting.length <= 200 && state.waiting.every(item => job(item))
    && (state.active === null || job(state.active, true))
    && typeof state.workerOnline === 'boolean' && Array.isArray(state.users) && state.users.length <= 1000
    && state.users.every(user => !!user && typeof user.userId === 'string' && typeof user.nickname === 'string' && count(user.accepted) && count(user.completed))
    && !!state.progress && typeof state.progress.phase === 'string'
    && Number.isFinite(state.progress.progress) && state.progress.progress >= 0 && state.progress.progress <= 1
    && (state.interactions === undefined || isInteractionState(state.interactions))
    && (state.rules === undefined || isTierRules(state.rules));
}

export function isTierRules(value: unknown): value is TierRules {
  if (!value || typeof value !== 'object') return false;
  const rules = value as TierRules;
  const gift = (v: TierRules['tier3Gift']) => !!v && typeof v.id === 'string' && typeof v.name === 'string';
  return typeof rules.commentKeyword === 'string' && gift(rules.tier3Gift) && gift(rules.tier4Gift);
}

export function isInteractionState(value: unknown): value is InteractionState {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<InteractionState>;
  const count = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
  return count(v.revision) && count(v.likes) && count(v.gifts) && !!v.channels
    && (['like', 'sparkle', 'halo', 'celebration'] as const).every(kind => {
      const channel = v.channels![kind];
      return !!channel && count(channel.sequence) && count(channel.total) && count(channel.count)
        && typeof channel.nickname === 'string' && channel.nickname.length <= 256
        && (channel.source === 'mock' || channel.source === 'live');
    });
}

export function socketURL(role: 'printer' | 'observer') {
  const url = new URL('/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('role', role);
  return url.href;
}
