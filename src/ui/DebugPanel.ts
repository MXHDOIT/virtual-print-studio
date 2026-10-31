import type { PrintSnapshot } from '../printing/PrintController';
import './debug.css';

export interface DebugActions {
  addOne: () => void;
  addBatch: () => void;
  setAuto: (enabled: boolean) => void;
  setPaused: (paused: boolean) => void;
  setSpeed: (speed: number) => void;
  setMaxWaiting: (count: number) => void;
  setInterval: (seconds: number) => void;
  clearWaiting: () => void;
  reset: () => void;
}

export interface DebugMetrics {
  fps: number;
  auto: boolean;
  interval: number;
  geometries: number;
  textures: number;
  drawCalls: number;
}

const phaseNames: Record<PrintSnapshot['phase'], string> = {
  idle: '等待新任务',
  loading: '准备头像',
  feeding: '打印头定位',
  printing: '正在打印',
  ejecting: '机械臂出卡',
  returning: '打印头归位',
};

const plusIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>';
const arrowIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M5 5h10v10"/></svg>';
const pauseIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 5v10M13 5v10"/></svg>';
const playIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6Z"/></svg>';

/** Debug-only DOM. A live capture never mounts this panel. */
export class DebugPanel {
  private readonly root = document.createElement('section');
  private readonly events = new AbortController();
  private readonly elements = new Map<string, HTMLElement>();
  private readonly queueRows: Array<{ row: HTMLLIElement; order: HTMLElement; name: HTMLElement; score: HTMLElement }> = [];
  private paused = false;
  private lastQueueKey = '';
  private lastRejection: string | null = null;
  private lastCapacity: number | null = null;

  constructor(host: HTMLElement, private readonly actions: DebugActions) {
    this.root.className = 'debug-panel';
    this.root.setAttribute('aria-label', '打印调试控制面板');
    this.root.innerHTML = `
      <header class="dp-header">
        <div class="dp-wordmark"><span class="dp-mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span>印象工坊</span></div>
        <p class="dp-subtitle">虚拟打印直播工作室</p>
        <a class="dp-live-link" href="/?mode=live" target="_blank" rel="noopener">打开直播画面 ${arrowIcon}</a>
      </header>

      <div class="dp-status-line"><span class="dp-status-dot" data-field="status-dot"></span><span data-field="status">打印机已就绪</span><span class="dp-status-hint">本地模拟</span></div>

      <section class="dp-current" aria-label="当前打印任务">
        <div class="dp-section-head"><span>当前任务</span><span class="dp-mono" data-field="sequence">—</span></div>
        <div class="dp-task-line"><strong data-field="nickname">等待第一位观众</strong><span class="dp-score" data-field="score"></span></div>
        <div class="dp-progress" role="progressbar" aria-label="卡片打印进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-field="progress"><span data-field="progress-fill"></span></div>
        <div class="dp-progress-caption"><span data-field="phase">等待新任务</span><span class="dp-mono" data-field="progress-text">0%</span></div>
      </section>

      <dl class="dp-statistics" aria-label="任务统计">
        <div><dt>已接收</dt><dd data-field="accepted">0</dd></div>
        <div><dt>已完成</dt><dd data-field="completed">0</dd></div>
        <div><dt>等待中</dt><dd data-field="waiting-count">0</dd></div>
      </dl>

      <section class="dp-controls" aria-label="模拟互动">
        <div class="dp-section-head"><span>模拟互动</span><span class="dp-small">每位观众，一张专属卡片</span></div>
        <div class="dp-button-row"><button class="dp-button dp-primary" type="button" data-action="add-one">${plusIcon} 添加一个用户</button><button class="dp-button dp-secondary" type="button" data-action="add-batch">批量添加 10 个</button></div>
        <label class="dp-toggle-row"><span><span class="dp-control-label">自动生成用户</span><span class="dp-control-hint">持续模拟直播互动</span></span><span class="dp-switch"><input type="checkbox" role="switch" data-field="auto" aria-label="自动生成用户"/><span></span></span></label>
        <div class="dp-speed-header"><label for="dp-speed">打印速度</label><output for="dp-speed" class="dp-mono" data-field="speed-value">1.00×</output></div>
        <input class="dp-range" id="dp-speed" type="range" min="0.25" max="3" step="0.25" value="1" aria-label="打印速度" data-field="speed"/>
        <div class="dp-range-labels"><span>0.25× · 慢速</span><span>3× · 快速</span></div>
        <button class="dp-button dp-pause" type="button" data-action="pause">${pauseIcon}<span data-field="pause-label">暂停打印</span></button>
      </section>

      <section class="dp-queue" aria-label="等待队列">
        <div class="dp-section-head"><span>等待队列 <span class="dp-queue-total" data-field="queue-capacity">0 / 30</span></span><button class="dp-text-button" type="button" data-action="clear">清空等待</button></div>
        <ol class="dp-queue-list" data-field="queue"></ol>
        <p class="dp-queue-empty" data-field="queue-empty">队列是空的，添加一位观众开始打印。</p>
        <p class="dp-queue-more" data-field="queue-more" hidden></p>
      </section>

      <details class="dp-settings">
        <summary>运行设置 <span aria-hidden="true">+</span></summary>
        <div class="dp-setting-row"><label for="dp-interval">自动事件间隔</label><span><input id="dp-interval" class="dp-number" type="number" min="1" max="15" step="1" value="5" data-field="interval" aria-label="自动事件间隔"/><span class="dp-unit">秒</span></span></div>
        <div class="dp-setting-row"><label for="dp-capacity">最大等待数量</label><span><input id="dp-capacity" class="dp-number" type="number" min="1" max="200" step="1" value="30" data-field="capacity" aria-label="最大等待数量"/><button class="dp-text-button" type="button" data-action="capacity">应用</button></span></div>
        <p class="dp-setting-note">队列满时拒绝新任务。暂停打印时，仍可接收互动。</p>
        <p class="dp-accounting" data-field="accounting">累计尝试 0 · 拒绝 0 · 已清空 0</p>
        <button class="dp-text-button dp-reset" type="button" data-action="reset">重置场景与统计</button>
      </details>

      <p class="dp-notice" data-field="notice" role="status" aria-live="polite" hidden></p>
      <footer class="dp-footer"><span><i aria-hidden="true"></i><span class="dp-mono" data-field="fps">—</span> 帧/秒</span><span data-field="resources">资源准备中</span></footer>
    `;
    host.append(this.root);
    this.root.querySelectorAll<HTMLElement>('[data-field]').forEach(element => this.elements.set(element.dataset.field!, element));
    const queue = this.field('queue');
    for (let index = 0; index < 5; index++) {
      const row = document.createElement('li');
      row.hidden = true;
      const order = document.createElement('span'); order.className = 'dp-queue-order';
      const name = document.createElement('span'); name.className = 'dp-queue-name';
      const score = document.createElement('span'); score.className = 'dp-queue-score';
      row.append(order, name, score); queue.append(row);
      this.queueRows.push({ row, order, name, score });
    }
    this.bind();
  }

  update(snapshot: PrintSnapshot, metrics: DebugMetrics) {
    this.paused = snapshot.paused;
    const active = snapshot.phase !== 'idle';
    this.text('status', snapshot.paused ? '打印已暂停' : active ? '打印机工作中' : '打印机已就绪');
    this.field('status-dot').classList.toggle('is-paused', snapshot.paused);
    this.field('status-dot').classList.toggle('is-working', active && !snapshot.paused);
    this.text('sequence', snapshot.currentTask ? `#${String(snapshot.sequence).padStart(4, '0')}` : '—');
    this.text('nickname', snapshot.currentTask?.nickname ?? (snapshot.phase === 'returning' ? '上一张卡片已完成' : '等待下一位观众'));
    this.text('score', snapshot.currentTask ? `${snapshot.currentTask.score} 分` : '');
    const progress = snapshot.phase === 'ejecting' || snapshot.phase === 'returning' ? 1 : snapshot.printProgress;
    const percent = Math.round(progress * 100);
    this.field('progress-fill').style.transform = `scaleX(${progress})`;
    this.field('progress').setAttribute('aria-valuenow', String(percent));
    this.text('progress-text', `${percent}%`);
    this.text('phase', `${snapshot.paused ? '已暂停 · ' : ''}${phaseNames[snapshot.phase]}`);
    this.text('accepted', snapshot.accepted.toLocaleString('zh-CN'));
    this.text('completed', snapshot.completed.toLocaleString('zh-CN'));
    this.text('waiting-count', String(snapshot.waiting.length));
    this.text('queue-capacity', `${snapshot.waiting.length} / ${snapshot.maxWaiting}`);
    this.text('speed-value', `${snapshot.speed.toFixed(2)}×`);
    this.input('auto').checked = metrics.auto;
    this.setInactiveValue('speed', snapshot.speed);
    this.setInactiveValue('interval', metrics.interval);
    // Preserve an unapplied edit when focus moves from the field to “应用”.
    if (snapshot.maxWaiting !== this.lastCapacity) {
      this.input('capacity').value = String(snapshot.maxWaiting);
      this.lastCapacity = snapshot.maxWaiting;
    }
    const pauseButton = this.action('pause');
    pauseButton.classList.toggle('is-paused', snapshot.paused);
    const pauseLabel = this.field('pause-label');
    if (pauseLabel.textContent !== (snapshot.paused ? '恢复打印' : '暂停打印')) {
      pauseButton.querySelector('svg')!.outerHTML = snapshot.paused ? playIcon : pauseIcon;
      this.text('pause-label', snapshot.paused ? '恢复打印' : '暂停打印');
    }
    this.action('clear').disabled = snapshot.waiting.length === 0;
    this.text('accounting', `累计尝试 ${snapshot.received} · 拒绝 ${snapshot.rejected} · 已清空 ${snapshot.cleared}`);
    this.text('fps', Number.isFinite(metrics.fps) && metrics.fps > 0 ? String(Math.round(metrics.fps)) : '—');
    this.text('resources', `${metrics.geometries} 几何体 · ${metrics.textures} 纹理`);
    this.field('resources').title = `每帧绘制 ${metrics.drawCalls} 次`;
    this.updateQueue(snapshot);
    if (snapshot.lastRejection !== this.lastRejection) {
      this.lastRejection = snapshot.lastRejection;
      if (snapshot.lastRejection) this.showNotice(snapshot.lastRejection);
      else this.showNotice('');
    }
  }

  /** The host can surface a rejected configuration change without a blocking dialog. */
  showNotice(message: string) {
    this.text('notice', message);
    this.field('notice').hidden = !message;
  }

  dispose() {
    this.events.abort();
    this.root.remove();
  }

  private bind() {
    const click = (name: string, handler: () => void) => this.action(name).addEventListener('click', () => this.run(handler), { signal: this.events.signal });
    click('add-one', this.actions.addOne);
    click('add-batch', this.actions.addBatch);
    click('pause', () => this.actions.setPaused(!this.paused));
    click('clear', this.actions.clearWaiting);
    click('reset', () => { this.actions.reset(); this.showNotice(''); });
    click('capacity', () => {
      const value = Number(this.input('capacity').value);
      if (!Number.isInteger(value) || value < 1 || value > 200) {
        this.showNotice('最大等待数量应为 1～200 之间的整数。'); return;
      }
      this.actions.setMaxWaiting(value);
    });
    this.input('auto').addEventListener('change', () => this.run(() => this.actions.setAuto(this.input('auto').checked)), { signal: this.events.signal });
    this.input('speed').addEventListener('input', () => this.run(() => this.actions.setSpeed(Number(this.input('speed').value))), { signal: this.events.signal });
    this.input('interval').addEventListener('change', () => this.run(() => {
      const value = Number(this.input('interval').value);
      if (!Number.isFinite(value) || value < 1 || value > 15) {
        this.showNotice('自动事件间隔应在 1～15 秒之间。'); return;
      }
      this.actions.setInterval(value);
    }), { signal: this.events.signal });
  }

  private run(handler: () => void) {
    try { handler(); } catch (error) { this.showNotice(error instanceof Error ? error.message : '操作未完成，请检查运行设置。'); }
  }

  private updateQueue(snapshot: PrintSnapshot) {
    const visible = snapshot.waiting.slice(0, 5);
    const key = `${snapshot.waiting.length}:${visible.map(task => `${task.taskId}:${task.nickname}:${task.score}`).join('|')}`;
    if (key === this.lastQueueKey) return;
    this.lastQueueKey = key;
    this.queueRows.forEach(({ row, order, name, score }, index) => {
      const task = visible[index];
      row.hidden = !task;
      if (!task) return;
      order.textContent = String(index + 1).padStart(2, '0');
      name.textContent = task.nickname;
      score.textContent = `${task.score} 分`;
    });
    this.field('queue-empty').hidden = snapshot.waiting.length > 0;
    const more = snapshot.waiting.length - visible.length;
    this.field('queue-more').hidden = more <= 0;
    this.text('queue-more', more > 0 ? `还有 ${more} 位观众等待打印` : '');
  }

  private field(name: string) { return this.elements.get(name)!; }
  private input(name: string) { return this.field(name) as HTMLInputElement; }
  private action(name: string) { return this.root.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!; }
  private text(name: string, value: string) { const element = this.field(name); if (element.textContent !== value) element.textContent = value; }
  private setInactiveValue(name: string, value: number) { const input = this.input(name); if (document.activeElement !== input && input.value !== String(value)) input.value = String(value); }
}
