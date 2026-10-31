import type { PrintSnapshot } from '../printing/PrintController';
import type { BackendState } from '../backend/protocol';

export interface ProposalInput {
  snapshot: PrintSnapshot;
  serverSource: boolean;
  backendState?: BackendState | null;
  connected?: boolean;
  workerBusy?: boolean;
}

export interface ProposalView {
  status: string;
  task: string;
  waiting: number;
  completed: number;
  speed: number;
  rejected: number;
  capacity: number;
  epoch: string;
}

const PHASE_LABELS: Record<PrintSnapshot['phase'], string> = {
  idle: '待机 · 等待参与',
  loading: '准备头像',
  feeding: '打印头定位',
  printing: '头像与底座逐层生成',
  ejecting: '机械臂夹取并摆放',
  returning: '打印头归位',
};

/** Presentation only: every count and state comes from the actual controller/server. */
export function proposalView(input: ProposalInput): ProposalView {
  const { snapshot, serverSource } = input;
  const server = serverSource ? input.backendState : null;
  const unavailable = serverSource && !input.connected;
  const paused = server?.config.paused ?? snapshot.paused;
  let status = unavailable
    ? input.workerBusy ? '已有打印窗口在线 · 当前窗口未执行' : '等待后台连接'
    : paused ? '主播已暂停演示' : PHASE_LABELS[snapshot.phase];
  if (!unavailable && !paused && snapshot.phase === 'printing') status += ` · ${Math.round(snapshot.printProgress * 100)}%`;
  const task = snapshot.currentTask?.nickname;
  const next = server?.active?.task.nickname;
  return {
    status,
    task: task ? `正在制作：${task}` : next ? `即将制作：${next}` : '本段为本地示例头像与虚构昵称',
    waiting: serverSource ? server?.waiting.length ?? 0 : snapshot.waiting.length,
    completed: serverSource ? server?.stats.completed ?? 0 : snapshot.completed,
    speed: server?.config.speed ?? snapshot.speed,
    rejected: serverSource ? server?.stats.rejected ?? 0 : snapshot.rejected,
    capacity: server?.config.maxWaiting ?? snapshot.maxWaiting,
    epoch: server?.epoch ?? 'local',
  };
}

/** Keep a short notice for new rejections; a reset never revives an old notice. */
export class ProposalNotice {
  private previous: { epoch: string; rejected: number } | null = null;
  private message = '';
  private expiresAt = 0;

  update(view: ProposalView, now: number): string {
    if (!this.previous || view.epoch !== this.previous.epoch || view.rejected < this.previous.rejected) {
      this.message = ''; this.expiresAt = 0;
    } else if (view.rejected > this.previous.rejected) {
      this.message = view.waiting >= view.capacity
        ? '演示队列已满，本次未加入，请稍后参与'
        : '本次请求未加入队列，请查看后台提示';
      this.expiresAt = now + 6000;
    }
    this.previous = { epoch: view.epoch, rejected: view.rejected };
    return now < this.expiresAt ? this.message : '';
  }
}

function fitText(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text;
  const chars = Array.from(text);
  while (chars.length && context.measureText(chars.join('') + '…').width > width) chars.pop();
  return chars.join('') + '…';
}

function text(context: CanvasRenderingContext2D, value: string, x: number, y: number, size: number, color = '#f6f3e9', weight = 400, maxWidth = 976) {
  context.font = `${weight} ${size}px "PingFang SC", "Microsoft YaHei", sans-serif`;
  context.fillStyle = color;
  context.fillText(fitText(context, value, maxWidth), x, y);
}

/** The same transparent pixels are displayed on the page and used in a recording. */
export function drawProposalOverlay(context: CanvasRenderingContext2D, width: number, height: number, view: ProposalView, notice = '') {
  context.clearRect(0, 0, width, height);
  context.save();
  context.scale(width / 1080, height / 1920);
  context.textBaseline = 'alphabetic';
  const top = context.createLinearGradient(0, 0, 0, 332);
  top.addColorStop(0, 'rgba(20,25,21,.92)');
  top.addColorStop(.82, 'rgba(20,25,21,.72)');
  top.addColorStop(1, 'rgba(20,25,21,0)');
  context.fillStyle = top; context.fillRect(0, 0, 1080, 332);
  text(context, '印象工坊 · 提案演示', 52, 86, 46, '#fffaf0', 600);
  text(context, '本地模拟互动 · 尚未接入抖音直播', 52, 136, 29, '#edcf91', 500);
  text(context, view.status, 52, 199, 33, '#fffaf0', 500);
  text(context, view.task, 52, 249, 27, '#e1e5dc', 400, 570);
  text(context, `等待 ${view.waiting}  ·  完成 ${view.completed}`, 660, 249, 27, '#e1e5dc', 400, 368);
  text(context, `动画速度 ${Number(view.speed.toFixed(2))}×`, 52, 289, 24, '#c2cdbf');

  // Shared participation and gift rules are drawn by InteractionOverlay.
  if (notice) {
    context.fillStyle = 'rgba(111,65,21,.96)';
    context.beginPath(); context.roundRect(40, 1500, 1000, 70, 14); context.fill();
    text(context, notice, 60, 1545, 29, '#fff2d5', 500, 960);
  }
  context.restore();
}

export class ProposalOverlay {
  readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private readonly notice = new ProposalNotice();
  private previousKey = '';

  constructor(host: HTMLElement) {
    this.canvas.width = 1080; this.canvas.height = 1920;
    this.canvas.dataset.proposalOverlay = '';
    this.canvas.setAttribute('aria-label', '提案演示说明与实时状态');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('无法创建提案演示说明画布');
    this.context = context;
    host.append(this.canvas);
  }

  render(input: ProposalInput, now = performance.now()) {
    const view = proposalView(input);
    const notice = this.notice.update(view, now);
    const key = JSON.stringify([view, notice]);
    if (key === this.previousKey) return;
    this.previousKey = key;
    drawProposalOverlay(this.context, this.canvas.width, this.canvas.height, view, notice);
  }

  dispose() { this.canvas.remove(); }
}
