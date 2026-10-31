import type { PrintController, PrintSnapshot } from '../printing/PrintController';
import { PrinterCoordinator } from './PrinterCoordinator';
import { isBackendState, socketURL, type ServerMessage } from './protocol';

export class BackendPrinter {
  readonly coordinator: PrinterCoordinator;
  status = '正在连接后台';
  private socket: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retry = 0;
  private stopped = false;
  private busy = false;
  private hasOwnedLease = false;

  constructor(controller: PrintController) {
    this.coordinator = new PrinterCoordinator(controller, message => {
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
    });
    this.connect();
  }

  get state() { return this.coordinator.state; }
  get sequence() { return this.coordinator.sequence; }
  complete(taskId: string) { this.coordinator.complete(taskId); }
  suspend(value: boolean) { this.coordinator.suspend(value); }
  tick(snapshot: PrintSnapshot) { this.coordinator.tick(snapshot); }
  diagnostics() {
    return { connected: this.coordinator.connected, status: this.status, workerBusy: this.busy,
      epoch: this.state?.epoch, revision: this.state?.revision, active: this.state?.active?.task.taskId,
      pendingCompletion: this.coordinator.pendingCompletion?.taskId ?? null };
  }

  dispose() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.coordinator.disconnect();
    this.socket?.close();
    this.socket = null;
  }

  private connect() {
    if (this.stopped || (this.busy && !this.hasOwnedLease)) return;
    const socket = new WebSocket(socketURL('printer'));
    this.socket = socket;
    socket.addEventListener('message', event => {
      if (this.socket !== socket || this.stopped) return;
      try {
        const message = JSON.parse(String(event.data)) as ServerMessage;
        if (message.type === 'state') {
          if (!isBackendState(message.state) || typeof message.lease !== 'string' || !message.lease) throw new Error('后台状态协议不兼容，已暂停打印。');
          this.coordinator.receiveState(message.state, message.lease);
          this.hasOwnedLease = true;
          this.busy = false;
          this.retry = 0;
          this.status = message.state.config.paused ? '后台已暂停打印' : '已连接后台';
        } else if (message.type === 'ack') this.coordinator.acknowledge(message);
        else if (message.type === 'error') {
          this.status = message.message;
          this.busy = message.code === 'worker_busy';
          this.coordinator.disconnect();
          console.warn('打印后台：', message.message);
          socket.close();
        }
      } catch (error) {
        this.status = error instanceof Error ? error.message : '后台数据无效';
        console.warn(this.status);
        this.coordinator.disconnect();
        socket.close();
      }
    });
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.coordinator.disconnect();
      if (this.stopped || (this.busy && !this.hasOwnedLease)) return;
      this.status = this.busy
        ? '正在等待旧打印连接释放，画面保持暂停；稍后自动重连。'
        : '后台连接中断，打印已暂停；正在重连。需要令牌时请先在管理页登录。';
      this.timer = setTimeout(() => this.connect(), Math.min(1000 * 2 ** this.retry++, 15000));
    });
    socket.addEventListener('error', () => socket.close());
  }
}
