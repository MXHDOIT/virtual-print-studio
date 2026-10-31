// Run only on a local proposal demo via the browser's developer tools.
// Records actual Go-backed tasks and the live scene; no simulated animation timeline.
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const log = [];
  const request = async (path, body) => {
    const response = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (body) log.push({ seconds: (performance.now() - started) / 1000, path, body, result: data });
    return data;
  };
  const control = (action, value) => request('/api/control', { action, value });
  const started = performance.now();
  let recorder, stream, animationFrame;
  const chunks = [];
  try {
    const source = document.querySelector('.capture-stage canvas:not([data-proposal-overlay]):not([data-interaction-overlay])');
    const overlay = document.querySelector('canvas[data-proposal-overlay]');
    const interactions = document.querySelector('canvas[data-interaction-overlay]');
    if (!source || !overlay || !interactions || !window.__printerStudio.diagnostics().backend?.connected) throw new Error('演示模式、互动层或后台连接未就绪');
    await control('reset'); await control('capacity', 2); await control('speed', 1);
    await wait(500);
    const output = document.createElement('canvas'); output.width = 1080; output.height = 1920;
    const context = output.getContext('2d');
    const draw = () => { context.drawImage(source, 0, 0, 1080, 1920); context.drawImage(overlay, 0, 0, 1080, 1920); context.drawImage(interactions,0,0,1080,1920); animationFrame = requestAnimationFrame(draw); };
    draw();
    // Wait for the first composed animation frame before the recorder takes its cover frame.
    await new Promise(resolve => requestAnimationFrame(resolve));
    stream = output.captureStream(30);
    const mimeType = ['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6000000 });
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(1000);
    window.__proposalRecording = { status: 'recording', log, started: new Date().toISOString() };
    await wait(4000);
    await request('/api/mock', { count: 1, priority: 0 });
    await wait(1500);
    await request('/api/interactions/mock', { kind: 'like', count: 1, nickname: '晴天' });
    await wait(3000);
    await request('/api/interactions/mock', { kind: 'gift', giftEffect: 'sparkle', count: 1, nickname: '小橘' });
    await wait(5000);
    await request('/api/interactions/mock', { kind: 'gift', giftEffect: 'halo', count: 1, nickname: '蓝鲸' });
    await wait(3000);
    await request('/api/interactions/mock', { kind: 'gift', giftEffect: 'celebration', count: 1, nickname: '星河' });
    const untilFinished = async (count, limit) => {
      const deadline = performance.now() + limit;
      while (performance.now() < deadline) {
        const state = await request('/api/state');
        if (state.stats.completed === count && !state.active && window.__printerStudio.snapshot().phase === 'idle') return state;
        await wait(250);
      }
      throw new Error('打印过程超时，录制不能当作完整素材');
    };
    await untilFinished(1, 35000);
    await wait(2000);
    await control('pause', true);
    await request('/api/mock', { count: 3, priority: 0 });
    await request('/api/interactions/mock', { kind: 'like', count: 20, nickname: '晚风' });
    await wait(6500);
    await control('pause', false);
    const final = await untilFinished(3, 65000);
    await wait(3500);
    recorder.stop(); await stopped;
    cancelAnimationFrame(animationFrame); stream.getTracks().forEach(track => track.stop());
    const blob = new Blob(chunks, { type: mimeType });
    const base64 = await new Promise((resolve,reject) => {const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob);});
    window.__proposalRecording = { status:'complete', base64, bytes:blob.size, log, final, diagnostics:window.__printerStudio.diagnostics(), finished:new Date().toISOString() };
    await control('capacity', 30);
  } catch (error) {
    if (recorder?.state === 'recording') recorder.stop();
    if (animationFrame) cancelAnimationFrame(animationFrame);
    stream?.getTracks().forEach(track => track.stop());
    window.__proposalRecording = {status:'failed',error:String(error),log};
  }
})();
