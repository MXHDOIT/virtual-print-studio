// Run this expression in the debug page's developer console after npm run preview.
// It uses only local mock tasks, and resets the scene when it finishes.
(async () => {
  const studio = window.__printerStudio;
  const results = [];
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const action = name => document.querySelector(`[data-action="${name}"]`).click();
  const field = (name, value, event = 'change') => {
    const input = document.querySelector(`[data-field="${name}"]`);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = String(value);
    input.dispatchEvent(new Event(event, { bubbles: true }));
  };
  const check = (name, condition) => { results.push({ name, passed: !!condition }); if (!condition) throw new Error(name); };
  try {
    action('reset');
    action('add-one'); action('add-batch');
    await wait(150);
    action('pause');
    const paused = studio.snapshot();
    check('单个和批量任务统计', paused.accepted === 11 && paused.waiting.length === 10 && !!paused.currentTask);
    await wait(250);
    check('暂停冻结当前阶段', studio.snapshot().phase === paused.phase && studio.snapshot().phaseProgress === paused.phaseProgress);
    field('speed', 3, 'input');
    check('调速保持当前进度', studio.snapshot().speed === 3 && studio.snapshot().phaseProgress === paused.phaseProgress);
    field('capacity', 10); action('capacity'); action('add-one');
    check('满队列明确拒绝新任务', studio.snapshot().maxWaiting === 10 && studio.snapshot().rejected === 1 && studio.snapshot().accepted === 11);
    field('capacity', 5); action('capacity');
    check('拒绝缩容丢弃已有任务', studio.snapshot().maxWaiting === 10 && studio.snapshot().waiting.length === 10);
    action('clear');
    check('清空等待保留当前任务', studio.snapshot().cleared === 10 && studio.snapshot().waiting.length === 0 && !!studio.snapshot().currentTask);
    action('pause'); await wait(200);
    check('恢复继续推进', !studio.snapshot().paused && (studio.snapshot().phase !== paused.phase || studio.snapshot().phaseProgress > paused.phaseProgress));
    action('reset');
    check('重置清空统计与场景', studio.snapshot().accepted === 0 && studio.snapshot().completed === 0 && studio.diagnostics().cards === 0);
    field('interval', 1); field('auto', true); await wait(1250); field('auto', false);
    check('自动事件实际生成任务', studio.snapshot().accepted >= 1);
    action('reset');
    studio.submit({ taskId: 'browser-avatar-fallback', userId: 'browser-user', nickname: '默认头像验证', avatarUrl: '/avatars/does-not-exist.svg', score: 100, source: 'mock', createdAt: Date.now() });
    await wait(250);
    check('失败头像不中断打印', studio.snapshot().phase !== 'loading' && studio.snapshot().currentTask?.nickname === '默认头像验证');
    await wait(5000);
    check('失败头像任务仍能完成', studio.snapshot().completed === 1);
    action('reset');
    studio.submit({ taskId: 'reset-during-loading', userId: 'browser-user', nickname: '重置竞态', avatarUrl: '/avatars/avatar-01.svg', score: 0, source: 'mock', createdAt: Date.now() });
    await wait(17); action('reset'); await wait(200);
    check('异步重置后不复活卡片', studio.snapshot().currentTask === null && studio.snapshot().accepted === 0 && studio.diagnostics().cards === 0);
    check('无图形上下文异常', studio.diagnostics().contextLost === false);
    return { passed: true, results, diagnostics: studio.diagnostics(), time: new Date().toISOString() };
  } catch (error) {
    return { passed: false, results, error: String(error), state: studio.snapshot(), diagnostics: studio.diagnostics() };
  } finally {
    action('reset'); field('capacity', 30); action('capacity'); field('interval', 15); field('speed', 1, 'input');
  }
})();
