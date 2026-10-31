/** One pending preparation per printer. Reset resolves old callers as cancelled. */
export class StationGate {
  private pending: { promise: Promise<boolean>; resolve: (ready: boolean) => void } | null = null;

  wait(docked: boolean): Promise<boolean> {
    if (docked) return Promise.resolve(true);
    if (!this.pending) {
      let resolve!: (ready: boolean) => void;
      const promise = new Promise<boolean>(done => { resolve = done; });
      this.pending = { promise, resolve };
    }
    return this.pending.promise;
  }

  update(docked: boolean) { if (docked) this.finish(true); }
  reset() { this.finish(false); }
  get waiting() { return this.pending !== null; }

  private finish(ready: boolean) {
    const pending = this.pending; this.pending = null; pending?.resolve(ready);
  }
}
