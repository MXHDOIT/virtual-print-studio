import { INTERACTION_RULES, type InteractionSnapshot } from './InteractionController';

export function interactionFeedback(snapshot: InteractionSnapshot, connected: boolean, serverSource: boolean) {
  const latest = snapshot.notice;
  if (latest) {
    const active = snapshot.effects.some(effect => effect.kind === latest.kind);
    const name = Array.from(latest.nickname || '观众');
    const nickname = name.length > 8 ? name.slice(0, 8).join('') + '…' : name.join('');
    const status = active ? latest.kind === 'sparkle' ? '显示中' : '播放中' : '已结束';
    if (latest.merged) return `${latest.source === 'mock' ? '模拟' : '互动'} · ${INTERACTION_RULES[latest.kind].label} · 合计×${latest.count}（含多次互动，${status}）`;
    return `${latest.source === 'mock' ? '模拟' : '互动'} · ${latest.kind === 'sparkle' ? '感谢 ' : ''}${nickname} · ${INTERACTION_RULES[latest.kind].label} ×${latest.count}（${status}）`;
  }
  return serverSource ? connected ? '点赞点亮机架 · 礼物按规则反馈' : '等待后台连接，互动效果尚未就绪' : '本地场景 · 互动效果请使用后台模式';
}

function line(context: CanvasRenderingContext2D, content: string, x: number, y: number, size: number, color = '#f7f1df', maxWidth = 976) {
  context.font = `500 ${size}px "PingFang SC", "Microsoft YaHei", sans-serif`; context.fillStyle = color;
  const chars = Array.from(content);
  if (context.measureText(content).width > maxWidth) {
    while (chars.length && context.measureText(chars.join('') + '…').width > maxWidth) chars.pop();
    content = chars.join('') + '…';
  }
  context.fillText(content, x, y);
}

/** Always-visible rules and truthful cumulative feedback, also capturable as pixels. */
export class InteractionOverlay {
  readonly canvas = document.createElement('canvas');
  private readonly context: CanvasRenderingContext2D;
  private key = '';

  constructor(host: HTMLElement, private readonly proposal: boolean) {
    this.canvas.width = 1080; this.canvas.height = 1920;
    this.canvas.dataset.interactionOverlay = '';
    this.canvas.setAttribute('aria-label', '观众互动规则与反馈');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:2';
    const context = this.canvas.getContext('2d'); if (!context) throw new Error('无法创建互动规则画布');
    this.context = context; host.append(this.canvas);
  }

  render(snapshot: InteractionSnapshot, connected: boolean, serverSource: boolean) {
    const latest = snapshot.notice;
    const feedback = interactionFeedback(snapshot, connected, serverSource);
    const key = JSON.stringify([snapshot.likes, snapshot.gifts, feedback]); if (key === this.key) return; this.key = key;
    const c = this.context; c.clearRect(0, 0, 1080, 1920); c.textBaseline = 'alphabetic';
    if (!this.proposal) {
      const gradient = c.createLinearGradient(0, 0, 0, 300); gradient.addColorStop(0, 'rgba(20,25,21,.87)'); gradient.addColorStop(.75, 'rgba(20,25,21,.65)'); gradient.addColorStop(1, 'rgba(20,25,21,0)'); c.fillStyle = gradient; c.fillRect(0, 0, 1080, 300);
      line(c, '印象工坊 · 互动打印', 52, 77, 42);
      line(c, '本地模拟演示 · 真实平台尚未联调', 52, 126, 28, '#edcf91');
    }
    line(c, `累计赞 ${snapshot.likes} · 礼物 ${snapshot.gifts}`, this.proposal ? 520 : 52, this.proposal ? 289 : 177, 25, '#d5ebdd', this.proposal ? 508 : 976);
    line(c, feedback, 52, this.proposal ? 325 : 224, 25, latest ? '#ffe2a3' : '#d9e0d5');
    const bottom = c.createLinearGradient(0, 1590, 0, 1920); bottom.addColorStop(0, 'rgba(20,25,21,0)'); bottom.addColorStop(.2, 'rgba(20,25,21,.81)'); bottom.addColorStop(1, 'rgba(20,25,21,.97)'); c.fillStyle = bottom; c.fillRect(0, 1590, 1080, 330);
    line(c, '礼物名称与价格仅作提案参考 · 尚未开通', 52, this.proposal ? 1646 : 1650, 24, '#d5ebdd');
    line(c, '免费评论「打印」→ 头像立牌｜点赞：灯带呼吸 2秒', 52, this.proposal ? 1685 : 1695, 29);
    line(c, '仙女棒 1抖：文字致谢 最长4秒（无3D特效）', 52, this.proposal ? 1727 : 1741, 27);
    line(c, '甜甜圈 52抖：金色圆环 1秒', 52, this.proposal ? 1768 : 1785, 27);
    line(c, '爱的爆炸 199抖：金色绽放 3秒', 52, this.proposal ? 1809 : 1829, 27);
    line(c, '新互动更新文字，同类合并；不插队、不改分值', 52, this.proposal ? 1846 : 1871, 25, '#d5ebdd');
    if (this.proposal) line(c, '模拟分值：0～53 每值 1.171875%；54～100 每值 0.78125%', 52, 1878, 24, '#d5ebdd');
    line(c, '评分为娱乐数值，不代表真实评价，不兑换奖品', 52, 1908, 25, '#edcf91');
  }

  dispose() { this.canvas.remove(); }
}
