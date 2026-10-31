import type { InteractionSnapshot } from '../interaction/InteractionController';
import type { RobotGiftSystem } from './RobotGiftSystem';
import type { TrainSystem } from './TrainSystem';
import type { PrintTier } from '../printing/PrintTask';

const STATION_STATUS: Record<string, string> = {
  coupling: '礼物车厢正在挂接',
  approaching: '列车即将到站', opening: '列车已停稳 · 站门开启',
  entering: '头像正在进站', closing: '货物已入站 · 站门关闭', returning: '空车返回发车站',
  'roof-rising': '礼盒正在升到站顶', 'roof-opening': '站顶礼盒开启', 'gift-display': '专属礼物 · 祝福送达',
};

interface WorkshopDisplay {
  waiting: number; completed: number; nickname: string; trainPhase: string;
  connected: boolean; feedback: InteractionSnapshot;
  waitingForTrain: boolean;
  paused: boolean;
  robot: ReturnType<RobotGiftSystem['diagnostics']>;
  tier: PrintTier;
  presentation: TrainSystem['presentation'];
}

export class WorkshopOverlay {
  readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private key = '';
  constructor(host: HTMLElement) {
    this.canvas.width = 1080; this.canvas.height = 1920;
    this.canvas.setAttribute('aria-label', '轨道工坊互动反馈');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2';
    this.context = this.canvas.getContext('2d')!; host.append(this.canvas);
  }

  render(state: WorkshopDisplay) {
    const notice = state.feedback.notice;
    const labels = { like: '灯光回应', sparkle: '机器人致谢', halo: '蛋糕专送', celebration: '花束专送' };
    const action = state.robot;
    const feedback = action.giftAction ? `${action.giftMerged ? '合计' : action.giftNickname || '观众'} · ${labels[action.giftAction]} ×${action.giftCount}`
      : notice ? `${notice.merged ? '合计' : notice.nickname || '观众'} · ${labels[notice.kind]} ×${notice.count}` : '① 普通头像  ② 皇冠  ③ 大皇冠头像  ④ 站顶开盒';
    const current = !state.connected ? '等待连接 · 请只保留一个打印执行窗口'
      : state.paused ? '打印与列车已暂停 · 可继续接收互动'
      : state.waitingForTrain ? `下一位 ${state.nickname} · 等待列车回站`
      : state.trainPhase === 'gift-loading' ? '列车已到机器人面前 · 装入礼盒'
      : state.trainPhase === 'entering' && state.tier === 4 ? '头像与礼盒一起进站'
      : STATION_STATUS[state.trainPhase] ? STATION_STATUS[state.trainPhase]
      : state.trainPhase !== 'docked' && state.trainPhase !== 'boarding' ? `${state.nickname || '观众'}的头像正在运送 · 第${state.tier}档`
      : state.nickname ? `正在为 ${state.nickname} 制作 · 第${state.tier}档` : '小车已就位，等待下一位观众';
    const presentation = state.presentation;
    const key = JSON.stringify([state.waiting, state.completed, current, feedback, presentation?.taskId, presentation ? Math.round(presentation.remaining * 10) : 0]);
    if (key === this.key) return; this.key = key;
    const c = this.context; c.clearRect(0, 0, 1080, 1920);
    const top = c.createLinearGradient(0, 0, 0, 230); top.addColorStop(0, '#142e2be6'); top.addColorStop(1, '#142e2b00'); c.fillStyle = top; c.fillRect(0, 0, 1080, 230);
    this.text('印象工坊', 58, 80, 38, '#f6e7c7');
    this.text('轨道车间 / 01', 58, 119, 20, '#d1dacc');
    c.textAlign = 'right'; this.text(`已完成 ${state.completed}  /  等待 ${state.waiting}`, 1022, 80, 23, '#e4e8da'); c.textAlign = 'left';
    this.text(current, 58, 168, 24, '#e8e0cc');
    if (presentation) {
      c.save();
      c.fillStyle = '#173b34f2'; c.strokeStyle = '#d1b36c'; c.lineWidth = 2;
      c.beginPath(); c.roundRect(68, 235, 944, 158, 18); c.fill(); c.stroke();
      c.textAlign = 'center';
      this.text(`${presentation.nickname} · ${presentation.name}`, 540, 287, 30, '#f2d69b', 856);
      this.text(presentation.blessing, 540, 341, 28, '#f1ead9', 856);
      c.restore();
    }
    const bottom = c.createLinearGradient(0, 1770, 0, 1920); bottom.addColorStop(0, '#142e2b00'); bottom.addColorStop(1, '#142e2be6'); c.fillStyle = bottom; c.fillRect(0, 1770, 1080, 150);
    this.text(feedback, 58, 1839, 27, '#f5e6bf');
    this.text('本地模拟预览 · 真实平台尚未联调 · 娱乐分值', 58, 1890, 21, '#c0cfbf');
  }

  dispose() { this.canvas.remove(); }
  private text(text: string, x: number, y: number, size: number, color: string, maxWidth = 960) {
    const c = this.context; c.font = `500 ${size}px "PingFang SC",sans-serif`; c.fillStyle = color;
    const chars = Array.from(text);
    while (chars.length && c.measureText(chars.join('')).width > maxWidth) chars.pop();
    c.fillText(chars.join('') + (chars.length < Array.from(text).length ? '…' : ''), x, y);
  }
}
