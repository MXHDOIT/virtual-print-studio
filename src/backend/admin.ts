import './admin.css';
import { isBackendState, socketURL, type BackendState, type ServerMessage } from './protocol';
import { printStyle } from '../printing/PrintStyle';

const app = document.querySelector<HTMLDivElement>('#app')!;
const workshopPreview = new URLSearchParams(location.search).get('scene') === 'workshop';
app.innerHTML = `
  <main class="admin-shell">
    <header class="admin-header">
      <div class="admin-brand"><span class="admin-mark" aria-hidden="true">印</span><div><h1>印象工坊</h1><p>虚拟打印直播 · 后台工作台</p></div></div>
      <a class="live-link" href="/?mode=live&source=server" target="_blank" rel="noopener">打开打印画面 ↗</a>
    </header>
    <div class="connection-bar" role="status"><span class="connection-dot" data-field="connection-dot"></span><span data-field="connection">正在连接后台…</span><span class="worker" data-field="worker">打印窗口未连接</span></div>
    <p class="notice" data-field="notice" role="status" hidden></p>
    <form class="login-panel" data-field="login" hidden>
      <label for="access-token">后台要求访问令牌</label>
      <div class="login-fields"><input id="access-token" name="token" type="password" autocomplete="off" placeholder="输入后台配置的访问令牌" required /><button class="button primary" type="submit">连接后台</button></div>
      <p class="muted">令牌仅用于本次登录，不写入浏览器本地存储或页面地址。</p>
    </form>
    <dl class="stats" aria-label="任务统计">
      <div class="stat"><dt>累计接收尝试</dt><dd data-field="received">0</dd></div>
      <div class="stat"><dt>已接收任务</dt><dd data-field="accepted">0</dd></div>
      <div class="stat"><dt>已完成打印</dt><dd data-field="completed">0</dd></div>
      <div class="stat"><dt>等待打印</dt><dd><span data-field="waiting">0</span><small data-field="capacity-label">/ 30</small></dd></div>
    </dl>
    <div class="admin-grid">
      <div>
        <section class="card" aria-label="当前打印任务">
          <div class="card-title"><h2>当前打印任务</h2><span class="tag" data-field="sequence">待机</span></div>
          <div class="card-body">
            <p class="muted" data-field="task-source">打开打印画面后，后台将开始派发任务</p>
            <div class="current-task"><strong class="task-name" data-field="nickname">等待第一位观众</strong><span class="task-score" data-field="score">—</span></div>
            <progress class="progress" data-field="progress" max="1" value="0" aria-label="打印进度"></progress>
            <div class="progress-caption"><span data-field="phase">待机</span><span data-field="percent">0%</span></div>
          </div>
        </section>
        <section class="card" aria-label="等待队列">
          <div class="card-title"><h2>等待队列</h2><button class="text-button" data-control data-action="clear">清空等待</button></div>
          <div class="card-body"><ol class="queue-list" data-field="queue"></ol><p class="empty" data-field="queue-empty">队列是空的，添加一位观众开始打印。</p><p class="muted" data-field="queue-more" hidden></p></div>
        </section>
        <section class="card" aria-label="用户打印次数">
          <div class="card-title"><h2>用户打印次数</h2><span class="muted">最近接收的 10 位观众</span></div>
          <div class="card-body"><table class="user-table"><thead><tr><th>观众昵称</th><th>接收</th><th>完成</th></tr></thead><tbody data-field="users"></tbody></table><p class="empty" data-field="users-empty">暂无用户数据</p></div>
        </section>
      </div>
      <div>
        <section class="card" aria-label="打印控制">
          <div class="card-title"><h2>模拟互动与打印控制</h2><span class="tag">后台驱动</span></div>
          <div class="card-body">
            <div class="button-row"><button class="button primary" data-control data-action="one">＋ 添加一个用户</button><button class="button" data-control data-action="batch">批量添加 10 个</button></div>
            <label class="row-label" for="priority"><span>手动任务优先级 <small>高者优先</small></span><select id="priority" data-control><option value="0">0 · 普通</option><option value="5">5 · 优先</option><option value="10">10 · 最高</option></select></label>
            <label class="row-label" for="auto"><span>自动生成用户 <small>每次 1 个任务</small></span><input id="auto" data-control type="checkbox" /></label>
            <label class="row-label" for="speed"><span>打印速度</span><span data-field="speed-label">1.00×</span></label>
            <input id="speed" data-control type="range" min="0.25" max="3" step="0.25" value="1" />
            <button class="button wide" data-control data-action="pause">暂停打印</button>
            <label class="row-label" for="interval"><span>自动事件间隔 <small>秒</small></span><input id="interval" data-control type="number" min="1" max="60" step="1" value="15" /></label>
            <label class="row-label" for="capacity"><span>最大等待数量</span><input id="capacity" data-control type="number" min="1" max="200" step="1" value="30" /></label>
            <div class="settings-note"><p class="muted">同优先级按到达顺序执行，正在打印的任务不会被抢占。队列满时拒绝新任务。</p></div>
          </div>
        </section>
        <section class="card" aria-label="抖音接入状态">
          <div class="card-title"><h2>抖音接入</h2><span class="tag" data-field="douyin-tag">未配置</span></div>
          <div class="card-body"><p class="muted" data-field="douyin">等待后台配置事件签名密钥和直播间。</p><p class="muted" style="margin-top:12px">配置完成不代表官方能力已获批；真实事件仍需获批玩法挂载到直播间。</p></div>
        </section>
        <section class="card" aria-label="点赞和礼物模拟">
          <div class="card-title"><h2>点赞和礼物模拟</h2><span class="tag">本地测试 · 不收费</span></div>
          <div class="card-body">
            <p class="muted">点赞点亮灯带，礼物触发装饰；不创建打印任务，不影响排队、速度或评分。</p>
            <label class="row-label" for="interaction-name"><span>模拟观众昵称</span><input id="interaction-name" maxlength="64" value="体验观众" /></label>
            <div class="button-row"><button class="button" data-control data-action="like">点赞 ×1</button><button class="button" data-control data-action="likes">点赞 ×20</button></div>
            <div class="button-row" style="margin-top:8px"><button class="button" data-control data-effect="sparkle" data-action="gift">仙女棒 · 文字致谢</button><button class="button" data-control data-effect="halo" data-action="gift">甜甜圈 · 金色圆环</button><button class="button" data-control data-effect="celebration" data-action="gift">爱的爆炸 · 金色绽放</button></div>
            <p class="muted" style="margin-top:12px" data-field="interaction-counts">点赞 0 · 礼物 0</p>
            <p class="muted" style="margin-top:8px">上述按钮只注入模拟事件，不会向抖音发送或购买礼物。</p>
          </div>
        </section>
        <section class="card" aria-label="运行管理"><div class="card-body"><p class="muted" data-field="accounting">拒绝 0 · 重复 0 · 已清空 0</p><button class="text-button" data-control data-action="reset" style="margin-top:12px">重置任务、统计和打印场景</button><p class="muted" style="margin-top:8px">重置会取消当前任务并关闭自动生成。内存数据在后台重启后清空。</p></div></section>
      </div>
    </div>
    <footer class="admin-footer"><span>只保持一个打印执行窗口 · 管理页可以同时打开多个</span><span>评分为程序生成的娱乐数值</span></footer>
  </main>`;

const liveLink = app.querySelector<HTMLAnchorElement>('.live-link')!;
const sceneLink = document.createElement('a'); sceneLink.className = 'scene-switch';
sceneLink.href = workshopPreview ? '/admin.html' : '/admin.html?scene=workshop';
sceneLink.textContent = workshopPreview ? '原版场景管理' : '体验小火车工坊';
liveLink.before(sceneLink);
if (workshopPreview) {
  liveLink.href = '/?mode=live&source=server&scene=workshop';
  liveLink.textContent = '打开小火车工坊 ↗';
  app.querySelector('.admin-brand p')!.textContent = '小火车＋机器人助手＋机械送礼 · 本地预览';
  app.querySelector('[aria-label="点赞和礼物模拟"] .card-body > p')!.textContent = '点赞点亮机器人胸灯；礼物触发挥手、蛋糕专送或花束专送，不改变打印队列、速度或评分。';
  const labels = { sparkle: '仙女棒 · 机器人致谢', halo: '甜甜圈 · 蛋糕专送', celebration: '爱的爆炸 · 花束专送' };
  for (const [effect, label] of Object.entries(labels)) app.querySelector<HTMLElement>(`[data-effect="${effect}"]`)!.textContent = label;
  app.querySelectorAll('[data-action="gift"]').forEach(button => button.remove());
  app.querySelector('[aria-label="点赞和礼物模拟"] h2')!.textContent = '点赞回应';
  app.querySelector('[aria-label="点赞和礼物模拟"] .card-body > p')!.textContent = '点赞只点亮机器人胸灯，不创建打印任务。四档打印请使用上方的体验按钮。';
  const tierPanel = document.createElement('section');
  tierPanel.className = 'card tier-panel'; tierPanel.setAttribute('aria-label', '四档互动规则');
  tierPanel.innerHTML = `<div class="card-title"><h2>四档互动打印</h2><span class="tag">模拟体验</span></div>
    <div class="card-body"><div class="tier-actions">
      <button class="button" data-control data-action="tier" data-tier="1">① 评论 · 普通头像</button>
      <button class="button" data-control data-action="tier" data-tier="2">② 关注 · 皇冠头像</button>
      <button class="button" data-control data-action="tier" data-tier="3">③ 礼物 · 1.6倍皇冠头像</button>
      <button class="button primary" data-control data-action="tier" data-tier="4">④ 礼物 · 大头像＋站顶开盒</button>
    </div><p class="muted" style="margin-top:12px">每次体验生成一张头像，按原队列顺序执行。第四档统一包装礼盒随头像进站，关门后升到站顶开盒；随机礼物与吉祥话一起出现、一起消失。</p>
    <p class="muted" style="margin-top:8px">关注档可本地模拟；真实关注事件尚待官方能力和回调协议确认。</p></div>
    <div class="card-title"><h2>触发规则配置</h2><span class="tag">保存后生效</span></div>
    <form class="card-body" id="tier-rules-form">
      <label class="rule-field">第一档 · 评论指定文案<input data-control id="rule-keyword" maxlength="100" required value="打印" /></label>
      <label class="rule-field">第三档 · 礼物名称<input data-control id="rule-gift3-name" maxlength="64" placeholder="待配置" /></label>
      <label class="rule-field">第三档 · sec_gift_id<input data-control id="rule-gift3-id" maxlength="256" placeholder="本应用核验的礼物标识" /></label>
      <label class="rule-field">第四档 · 礼物名称<input data-control id="rule-gift4-name" maxlength="64" placeholder="待配置" /></label>
      <label class="rule-field">第四档 · sec_gift_id<input data-control id="rule-gift4-id" maxlength="256" placeholder="须与第三档不同" /></label>
      <button class="button primary wide" data-control type="submit">保存四档规则</button>
      <p class="muted" style="margin-top:12px">名称用于展示，真实触发按 sec_gift_id 精确匹配。留空可禁用对应礼物。规则保存到本地文件，服务重启后保留。</p>
      <p class="muted" data-field="tier-rules-status" style="margin-top:8px">正在读取配置…</p>
    </form>`;
  app.querySelector('[aria-label="打印控制"]')!.before(tierPanel);
}

const field = <T extends HTMLElement = HTMLElement>(name: string) => app.querySelector<T>(`[data-field="${name}"]`)!;
const input = (name: string) => app.querySelector<HTMLInputElement>(`#${name}`)!;
const text = (name: string, value: string | number) => { field(name).textContent = String(value); };
let state: BackendState | null = null;
let socket: WebSocket | null = null;
let connected = false;
let requestPending = false;
let rulesEdited = false;
let stopped = false;
let retry = 0;
let reconnect: ReturnType<typeof setTimeout> | undefined;
const listeners = new AbortController();

function notice(message: string) { text('notice', message); field('notice').hidden = !message; }
function controls() {
  app.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('[data-control]').forEach(element => { element.disabled = !connected || requestPending; });
}
function connection(value: boolean, message: string) {
  connected = value;
  field('connection-dot').classList.toggle('online', value);
  text('connection', message);
  controls();
}
function setValue(name: string, value: number) { const element = input(name); if (document.activeElement !== element) element.value = String(value); }
const phaseNames: Record<string, string> = { idle: '等待新任务', waiting: '等待打印头就绪', loading: '准备头像', feeding: '打印头定位', printing: '正在打印', ejecting: '机械臂出卡', returning: '打印头归位' };

function render(next: BackendState) {
  if (state?.epoch === next.epoch && next.revision < state.revision) return;
  state = next;
  const active = next.active;
  text('worker', next.workerOnline ? '打印窗口已连接' : '打印窗口未连接');
  for (const name of ['received', 'accepted', 'completed'] as const) text(name, next.stats[name].toLocaleString('zh-CN'));
  text('waiting', next.waiting.length);
  text('capacity-label', `/ ${next.config.maxWaiting}`);
  text('sequence', active ? `#${String(active.sequence).padStart(4, '0')}` : '待机');
  if (workshopPreview && active) text('sequence', `#${String(active.sequence).padStart(4, '0')} · 第${active.task.tier ?? 1}档`);
  text('task-source', active ? `${active.task.source === 'live' ? '直播互动' : '模拟互动'} · 优先级 ${active.priority}` : '打开打印画面后，后台将开始派发任务');
  text('nickname', active?.task.nickname ?? '等待下一位观众');
  text('score', active ? `${active.task.score} 分` : '—');
  const progress = active ? Math.max(0, Math.min(1, next.progress.progress)) : 0;
  field<HTMLProgressElement>('progress').value = progress;
  text('percent', `${Math.round(progress * 100)}%`);
  text('phase', !next.workerOnline ? '等待打印窗口连接' : next.config.paused ? '打印已暂停' : workshopPreview && next.progress.phase === 'returning' ? '运输与到站展示' : phaseNames[next.progress.phase] ?? '等待状态更新');
  input('auto').checked = next.config.auto;
  setValue('speed', next.config.speed);
  text('speed-label', `${next.config.speed.toFixed(2)}×`);
  setValue('interval', next.config.interval);
  setValue('capacity', next.config.maxWaiting);
  app.querySelector<HTMLButtonElement>('[data-action="pause"]')!.textContent = next.config.paused ? '恢复打印' : '暂停打印';
  text('accounting', `拒绝 ${next.stats.rejected} · 重复 ${next.stats.duplicate} · 已清空 ${next.stats.cleared}`);
  text('interaction-counts', `点赞 ${next.interactions?.likes ?? 0} · 礼物 ${next.interactions?.gifts ?? 0}`);
  const configured = next.integration?.douyinConfigured;
  text('douyin-tag', configured ? '回调已配置' : '未配置');
  text('douyin', configured ? `回调已配置。评论关键词“${next.integration?.keyword ?? '打印'}”触发打印，点赞触发灯带；礼物须配置经本应用核验的 sec_gift_id 后匹配。尚未完成真实直播联调。` : '尚未启用真实事件接收。配置签名密钥和允许的直播间后可进行官方联调。');

  const queue = field('queue');
  queue.replaceChildren(...next.waiting.slice(0, 12).map((job, index) => {
    const row = document.createElement('li');
    for (const [className, content] of [['queue-order', String(index + 1).padStart(2, '0')], ['queue-name', job.task.nickname], ['queue-meta', `${workshopPreview ? printStyle(job.task).label + ' · ' : ''}优先级 ${job.priority} · ${job.task.score} 分`]]) {
      const item = document.createElement('span'); item.className = className; item.textContent = content; row.append(item);
    }
    return row;
  }));
  field('queue-empty').hidden = next.waiting.length > 0;
  field('queue-more').hidden = next.waiting.length <= 12;
  text('queue-more', `还有 ${Math.max(0, next.waiting.length - 12)} 个任务等待中`);
  field('users').replaceChildren(...next.users.slice(0, 10).map(user => {
    const row = document.createElement('tr');
    for (const value of [user.nickname, user.accepted, user.completed]) { const cell = document.createElement('td'); cell.textContent = String(value); row.append(cell); }
    return row;
  }));
  field('users-empty').hidden = next.users.length > 0;
  if (workshopPreview) {
    const rules = next.rules;
    text('tier-rules-status', rules ? `评论“${rules.commentKeyword}” · 第三档：${rules.tier3Gift.id ? rules.tier3Gift.name : '未启用'} · 第四档：${rules.tier4Gift.id ? rules.tier4Gift.name : '未启用'}` : '当前后台尚未提供四档规则，请启动最新服务。');
    if (rules && !rulesEdited) {
      input('rule-keyword').value = rules.commentKeyword;
      input('rule-gift3-name').value = rules.tier3Gift.name; input('rule-gift3-id').value = rules.tier3Gift.id;
      input('rule-gift4-name').value = rules.tier4Gift.name; input('rule-gift4-id').value = rules.tier4Gift.id;
    }
  }
}

async function request(path: string, body?: object) {
  const response = await fetch(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data: unknown = await response.json().catch(() => null);
  if (response.status === 401) { field('login').hidden = false; connection(false, '需要访问令牌，请先登录'); }
  if (!response.ok) {
    const error = data as { error?: string; message?: string } | null;
    throw new Error(error?.error ?? error?.message ?? `请求失败（${response.status}）`);
  }
  return data;
}

async function connect() {
  if (stopped) return;
  clearTimeout(reconnect);
  try {
    const initial = await request('/api/state');
    if (!isBackendState(initial)) throw new Error('后台返回的状态格式无效。');
    render(initial);
    field('login').hidden = true;
    const current = new WebSocket(socketURL('observer'));
    socket = current;
    current.addEventListener('message', event => {
      if (socket !== current || stopped) return;
      try {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === 'state') {
          if (!isBackendState(message.state)) throw new Error('后台状态协议不兼容。');
          render(message.state); retry = 0;
          connection(true, '后台已连接 · 状态实时同步');
        } else if (message.type === 'error') notice(message.message);
      } catch { notice('后台消息无法读取，请检查服务版本。'); current.close(); }
    });
    current.addEventListener('close', () => { if (socket === current && !stopped) scheduleReconnect(); });
    current.addEventListener('error', () => current.close());
  } catch (error) {
    if (field('login').hidden) connection(false, error instanceof Error ? error.message : '无法连接后台');
    if (!stopped) scheduleReconnect();
  }
}
function scheduleReconnect() {
  if (stopped) return;
  connection(false, field('login').hidden ? '后台连接中断，正在重连；操作已暂停' : '需要访问令牌，请先登录');
  clearTimeout(reconnect);
  reconnect = setTimeout(() => { void connect(); }, Math.min(1000 * 2 ** retry++, 15000));
}
async function mutate(path: string, body: object) {
  if (!connected || requestPending) return;
  requestPending = true; controls(); notice('');
  try {
    const data = await request(path, body) as { accepted?: boolean; reason?: string; results?: { accepted: boolean; reason?: string }[] };
    if (data.results) {
      const accepted = data.results.filter(result => result.accepted).length;
      const rejected = data.results.length - accepted;
      notice(rejected ? `已接收 ${accepted} 个任务，拒绝 ${rejected} 个：${data.results.find(result => !result.accepted)?.reason ?? '队列已满'}` : `已接收 ${accepted} 个任务。`);
    }
    else if (typeof data.accepted === 'boolean') notice(data.accepted ? '已接收模拟互动；打印队列和分值保持不变。' : data.reason ?? '互动未被接收。');
  } catch (error) { notice(error instanceof Error ? error.message : '操作失败'); }
  finally { requestPending = false; controls(); }
}
const control = (action: string, value?: number | boolean) => mutate('/api/control', value === undefined ? { action } : { action, value });
app.addEventListener('click', event => {
  const target = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-action]');
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'one' || action === 'batch') void mutate('/api/mock', { count: action === 'one' ? 1 : 10, priority: Number(input('priority').value) });
  else if (action === 'tier') void mutate('/api/tiers/mock', { tier: Number(target.dataset.tier), count: 1, priority: Number(input('priority').value) });
  else if (action === 'like' || action === 'likes' || action === 'gift') void mutate('/api/interactions/mock', {
    kind: action === 'gift' ? 'gift' : 'like', count: action === 'likes' ? 20 : 1,
    ...(action === 'gift' ? { giftEffect: target.dataset.effect } : {}), nickname: input('interaction-name').value.trim() || '体验观众',
  });
  else if (action === 'pause') void control('pause', !state?.config.paused);
  else if (action === 'clear' || action === 'reset') void control(action);
}, { signal: listeners.signal });
if (workshopPreview) {
  const form = app.querySelector<HTMLFormElement>('#tier-rules-form')!;
  form.addEventListener('input', () => { rulesEdited = true; }, { signal: listeners.signal });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!connected || requestPending || !form.reportValidity()) return;
    const rules = { commentKeyword: input('rule-keyword').value.trim(),
      tier3Gift: { name: input('rule-gift3-name').value.trim(), id: input('rule-gift3-id').value.trim() },
      tier4Gift: { name: input('rule-gift4-name').value.trim(), id: input('rule-gift4-id').value.trim() } };
    requestPending = true; controls();
    try {
      const result = await request('/api/rules', rules);
      if (!isBackendState(result)) throw new Error('规则保存响应格式无效。');
      rulesEdited = false; render(result); notice('四档触发规则已保存，后续事件使用新规则；已排队任务保持原档位。');
    } catch (error) { notice(error instanceof Error ? error.message : '规则保存失败'); }
    finally { requestPending = false; controls(); }
  }, { signal: listeners.signal });
}
for (const name of ['speed', 'capacity', 'interval', 'auto']) input(name).addEventListener('change', () => {
  const element = input(name);
  if (!element.reportValidity()) return;
  void control(name, name === 'auto' ? element.checked : Number(element.value));
}, { signal: listeners.signal });
input('speed').addEventListener('input', () => text('speed-label', `${Number(input('speed').value).toFixed(2)}×`), { signal: listeners.signal });
field<HTMLFormElement>('login').addEventListener('submit', event => {
  event.preventDefault();
  const token = input('access-token').value;
  void request('/api/session', { token }).then(() => {
    input('access-token').value = ''; field('login').hidden = true; notice('');
    socket?.close(); socket = null; void connect();
  }).catch(error => notice(error instanceof Error ? error.message : '登录失败'));
}, { signal: listeners.signal });

controls();
void connect();
if (import.meta.hot) import.meta.hot.dispose(() => { stopped = true; listeners.abort(); clearTimeout(reconnect); socket?.close(); });
