// Run in the project's live page through the browser developer console.
// This replaces only local test tasks; do not run against a real broadcast.
(async () => {
  const checks = [];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const call = async (path, body) => {
    const response = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    return response.json();
  };
  const control = (action, value) => call('/api/control', { action, value });
  const check = (name, condition, detail) => { checks.push({ name, passed: !!condition, detail }); if (!condition) throw new Error(name); };
  try {
    await control('reset'); await control('pause', true); await control('capacity', 2);
    const batch = await call('/api/mock', { count: 3, priority: 0 });
    let state = await call('/api/state');
    check('队列容量与拒绝统计', batch.results.filter(x => x.accepted).length === 2 && state.stats.rejected === 1 && state.waiting.length === 2 && !state.active, state.stats);
    await control('clear'); state = await call('/api/state');
    check('清空等待保留统计', state.waiting.length === 0 && state.stats.cleared === 2, state.stats);
    await control('reset'); await control('capacity', 30); await control('speed', 3);
    await call('/api/mock', { count: 2, priority: 0 });
    await wait(1000); await control('pause', true); await wait(250);
    const before = window.__printerStudio.snapshot(); await wait(600); const after = window.__printerStudio.snapshot();
    check('后台暂停冻结动画', before.paused && after.paused && before.phase === after.phase && before.phaseProgress === after.phaseProgress, {before, after});
    await control('pause', false);
    const deadline = Date.now() + 22000;
    do { await wait(250); state = await call('/api/state'); } while (state.stats.completed < 2 && Date.now() < deadline);
    const diagnostics = window.__printerStudio.diagnostics();
    check('后台任务完成回执', state.stats.accepted === 2 && state.stats.completed === 2 && state.waiting.length === 0 && !state.active, state.stats);
    check('前端与后台完成数一致', window.__printerStudio.snapshot().completed === 2, window.__printerStudio.snapshot());
    check('直播模式无调试界面且有界回收', !document.querySelector('.control-column') && diagnostics.cards <= 4 && diagnostics.backend.connected, diagnostics);
    await control('reset'); await wait(350);
    check('重置同步到场景', window.__printerStudio.snapshot().completed === 0 && window.__printerStudio.diagnostics().cards === 0, window.__printerStudio.diagnostics());
    await control('speed', 1);
    window.__backendChecks = { finished:true, checks, state:await call('/api/state'), at:new Date().toISOString() };
  } catch(error) {window.__backendChecks = {finished:true, checks, error:String(error), at:new Date().toISOString()};}
})();
