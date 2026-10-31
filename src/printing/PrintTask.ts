export type PrintTier = 1 | 2 | 3 | 4;
export type ArrivalGiftId = 'fortune-cat' | 'gold-ingot' | 'flower' | 'cake';
export const ARRIVAL_GIFT_IDS: readonly ArrivalGiftId[] = ['fortune-cat', 'gold-ingot', 'flower', 'cake'];

export interface PrintTask {
  taskId: string;
  userId: string;
  nickname: string;
  avatarUrl: string;
  score: number;
  source: 'mock' | 'live';
  createdAt: number;
  tier?: PrintTier;
  giftId?: ArrivalGiftId;
}

export interface EnqueueResult {
  accepted: boolean;
  reason?: string;
}

/** Validate at the event boundary so malformed input never reaches a card texture. */
export function validatePrintTask(task: unknown): task is PrintTask {
  if (typeof task !== 'object' || task === null) return false;
  const value = task as Partial<PrintTask>;
  return typeof value.taskId === 'string' && value.taskId.trim().length > 0
    && typeof value.userId === 'string' && value.userId.trim().length > 0
    && typeof value.nickname === 'string' && value.nickname.trim().length > 0
    && typeof value.avatarUrl === 'string'
    && typeof value.score === 'number' && Number.isFinite(value.score) && value.score >= 0 && value.score <= 100
    && (value.source === 'mock' || value.source === 'live')
    && typeof value.createdAt === 'number' && Number.isFinite(value.createdAt) && value.createdAt >= 0
    && (value.tier === undefined || [1, 2, 3, 4].includes(value.tier))
    && (value.giftId === undefined || value.tier === 4 && ARRIVAL_GIFT_IDS.includes(value.giftId));
}
