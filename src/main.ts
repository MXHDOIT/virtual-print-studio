import './style.css';
import { PrinterScene } from './scene/PrinterScene';
import { CardAnimator } from './animation/CardAnimator';
import { PrintController } from './printing/PrintController';
import { MockEventSource } from './events/MockEventSource';
import { DebugPanel } from './ui/DebugPanel';
import type { PrintTask } from './printing/PrintTask';
import { BackendPrinter } from './backend/BackendPrinter';
import { ProposalOverlay } from './proposal/ProposalOverlay';
import { InteractionController } from './interaction/InteractionController';
import { InteractionEffects } from './interaction/InteractionEffects';
import { InteractionOverlay } from './interaction/InteractionOverlay';
import { WorkshopStage } from './workshop/WorkshopStage';
import { WorkshopOverlay } from './workshop/WorkshopOverlay';

const query = new URLSearchParams(location.search);
const serverSource = query.get('source') === 'server';
const workshopMode = query.get('scene') === 'workshop' && query.get('proposal') !== '1';
const live = query.get('mode') === 'live' || serverSource;
const app = document.querySelector<HTMLDivElement>('#app')!;
document.body.classList.toggle('live-mode', live);
app.innerHTML = live ? '<main class="capture-stage" aria-label="直播画面"></main>' : `
  <main class="workspace">
    <section class="preview-column" aria-label="直播场景预览">
      <div class="preview-heading"><span><i></i> 场景预览</span><span>9:16 · 实时渲染</span></div>
      <div class="capture-stage"></div>
      <div class="preview-footer"><span>01 / 虚拟打印工作台</span><span>1080 × 1920</span></div>
    </section>
    <aside class="control-column" aria-label="调试工具"></aside>
  </main>`;
const host = app.querySelector<HTMLElement>('.capture-stage')!;
let scene: PrinterScene;
try {
  scene = new PrinterScene(host, workshopMode);
} catch (error) {
  host.innerHTML = '<div class="render-error"><strong>无法启动 3D 场景</strong><p>请启用浏览器硬件加速，使用支持 WebGL 2 的桌面浏览器后刷新。</p></div>';
  throw error;
}
const workshop = workshopMode ? new WorkshopStage(scene.scene) : undefined;
const cards = new CardAnimator(scene.printRoot, scene.model, workshop ? { deliver: (card, release) => workshop.deliver(card, release) } : undefined);
const proposal = query.get('proposal') === '1' ? new ProposalOverlay(host) : undefined;
const interactions = new InteractionController();
const interactionEffects = workshop ? undefined : new InteractionEffects(scene.scene);
const interactionOverlay = workshop ? undefined : new InteractionOverlay(host, !!proposal);
const workshopOverlay = workshop ? new WorkshopOverlay(host) : undefined;
let backend: BackendPrinter | undefined;
let preparationGeneration = 0;
let workshopDeliveryTask: PrintTask | undefined;
const controller = new PrintController({ hooks: {
  onTaskStart: async (task, sequence) => {
    const generation = preparationGeneration;
    if (workshop && !await workshop.readyForPrint(task)) return;
    if (generation !== preparationGeneration) return;
    await cards.begin(task, backend?.sequence ?? sequence);
  },
  onTaskComplete: task => {
    cards.complete();
    if (workshop && backend) {
      workshopDeliveryTask = task;
      workshop.afterDelivery(() => { workshopDeliveryTask = undefined; backend?.complete(task.taskId); });
    } else backend?.complete(task.taskId);
  },
  onReset: () => { preparationGeneration++; workshopDeliveryTask = undefined; interactions.reset(); workshop?.reset(); cards.reset(); },
}});
let panel: DebugPanel | undefined;
const mock = new MockEventSource(task => controller.enqueue(task));
mock.setInterval(15);
let fps = 0;
let running = true;
let frame = 0;
let lastTime = 0;
let sampleStart = 0;
let sampleFrames = 0;
let uiElapsed = 0;
let contextLost = false;
let wasPausedBeforeLoss = false;
const listeners = new AbortController();

function reset() { mock.reset(); controller.reset(); updatePanel(); }
if (!live) panel = new DebugPanel(app.querySelector<HTMLElement>('.control-column')!, {
  addOne: () => { mock.addOne(); updatePanel(); },
  addBatch: () => { mock.addBatch(10); updatePanel(); },
  setAuto: enabled => { mock.setAuto(enabled); updatePanel(); },
  setPaused: paused => { controller.setPaused(paused); updatePanel(); },
  setSpeed: speed => { controller.setSpeed(speed); updatePanel(); },
  setMaxWaiting: count => {
    if (!controller.setMaxWaiting(count)) panel?.showNotice('容量必须是 1～200 的整数，且不能小于当前等待数量。');
    updatePanel();
  },
  setInterval: seconds => {
    if (!mock.setInterval(seconds)) panel?.showNotice('自动事件间隔必须在 1～15 秒之间。');
    updatePanel();
  },
  clearWaiting: () => { controller.clearWaiting(); updatePanel(); },
  reset,
});
if (workshop && panel) {
  app.querySelector<HTMLAnchorElement>('.control-column a')!.href = '/?mode=live&scene=workshop';
}

// Both modes start the same real simulation. ?auto=0 opens an empty, manual scene.
if (serverSource) { backend = new BackendPrinter(controller); backend.suspend(document.hidden); }
else if (query.get('auto') !== '0') { mock.addOne(); mock.setAuto(true); }
const configuredSpeed = Number(query.get('speed'));
if (!serverSource && query.has('speed')) controller.setSpeed(configuredSpeed);

function updatePanel() {
  const snapshot = controller.snapshot;
  scene.model.updateStatus(backend?.state?.waiting.length ?? snapshot.waiting.length, backend?.state?.stats.completed ?? snapshot.completed);
  panel?.update(snapshot, { fps, auto: mock.enabled, interval: mock.interval, ...scene.getDiagnostics() });
}
function render(now: number) {
  if (!running) return;
  frame = requestAnimationFrame(render);
  if (document.hidden || contextLost) { lastTime = 0; sampleStart = 0; sampleFrames = 0; return; }
  const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.1) : 0;
  lastTime = now;
  mock.update(dt); controller.update(dt);
  const state = controller.snapshot;
  backend?.tick(workshopDeliveryTask ? { ...state, currentTask: workshopDeliveryTask, phase: 'returning', printProgress: 1 } : state);
  if (backend?.state) interactions.sync(backend.state.epoch, backend.state.interactions);
  interactions.update(dt);
  const feedback = interactions.snapshot;
  cards.update(state, dt);
  interactionEffects?.update(feedback);
  workshop?.update(dt, state, feedback);
  scene.render();
  proposal?.render({ snapshot: state, serverSource, backendState: backend?.state, ...backend?.diagnostics() }, now);
  interactionOverlay?.render(feedback, backend?.diagnostics().connected ?? false, serverSource);
  workshopOverlay?.render({ waiting: backend?.state?.waiting.length ?? state.waiting.length,
    completed: backend?.state?.stats.completed ?? state.completed, nickname: (state.currentTask ?? workshopDeliveryTask)?.nickname ?? '',
    tier: (state.currentTask ?? workshopDeliveryTask)?.tier ?? 1, presentation: workshop!.train.presentation,
    trainPhase: workshop!.train.phase, waitingForTrain: workshop!.diagnostics().waitingForTrain, paused: state.paused,
    robot: workshop!.robot.diagnostics(), connected: !serverSource || !!backend?.diagnostics().connected, feedback });
  sampleFrames++;
  if (!sampleStart) sampleStart = now;
  if (now - sampleStart >= 1000) { fps = Math.round(sampleFrames * 1000 / (now - sampleStart)); sampleFrames = 0; sampleStart = now; }
  uiElapsed += dt;
  if (uiElapsed >= 0.1) { uiElapsed = 0; updatePanel(); }
}
const visibility = () => { lastTime = 0; sampleStart = 0; sampleFrames = 0; backend?.suspend(document.hidden || contextLost); };
document.addEventListener('visibilitychange', visibility, { signal: listeners.signal });
scene.renderer.domElement.addEventListener('webglcontextlost', event => {
  event.preventDefault(); contextLost = true; wasPausedBeforeLoss = controller.snapshot.paused; controller.setPaused(true);
  backend?.suspend(true);
  panel?.showNotice('图形上下文暂时不可用，已暂停打印，恢复后继续。'); updatePanel();
}, { signal: listeners.signal });
scene.renderer.domElement.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  if (backend) backend.suspend(document.hidden); else controller.setPaused(wasPausedBeforeLoss);
  lastTime = 0;
}, { signal: listeners.signal });

// Small local inspection surface, also useful for integrating a future event source.
const studio = {
  snapshot: () => controller.snapshot,
  diagnostics: () => ({ ...scene.getDiagnostics(), cards: cards.cardCount, maxCards: workshop ? 1 : cards.maxHistory + 1, fps, hidden: document.hidden, contextLost, live, backend: backend?.diagnostics() ?? null, interactions: interactions.snapshot, workshop: workshop?.diagnostics() ?? null, viewport: { width: scene.renderer.domElement.width, height: scene.renderer.domElement.height } }),
  submit: (task: PrintTask) => backend ? { accepted: false, reason: '后台模式请通过管理页提交任务。' } : controller.enqueue(task),
};
Object.defineProperty(window, '__printerStudio', { value: studio, configurable: true });
frame = requestAnimationFrame(render);
updatePanel();
if (import.meta.hot) import.meta.hot.dispose(() => {
  running = false; cancelAnimationFrame(frame); listeners.abort(); backend?.dispose(); mock.reset(); controller.reset(); interactions.reset(); panel?.dispose(); proposal?.dispose(); interactionOverlay?.dispose(); interactionEffects?.dispose(); workshopOverlay?.dispose(); workshop?.dispose(); cards.dispose(); scene.dispose();
  delete (window as unknown as Record<string, unknown>).__printerStudio;
});
