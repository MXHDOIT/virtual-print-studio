import type { PrintTask } from './PrintTask';

export const LARGE_AVATAR_SCALE = 1.60;

export function printStyle(task: Pick<PrintTask, 'tier'>) {
  const tier = task.tier ?? 1;
  return { tier, bordered: tier >= 2, crowned: tier >= 2, scale: tier >= 3 ? LARGE_AVATAR_SCALE : 1,
    label: ['普通头像', '皇冠头像', '大头像', '到站礼遇'][tier - 1] };
}
