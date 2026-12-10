/** Ordered SSE output with a per-connection memory ceiling for slow readers. */
export interface SseResponse {
  readonly writableEnded: boolean;
  write(frame: string): boolean;
  end(): void;
  destroy(): void;
  once(event: 'drain' | 'close', listener: () => void): unknown;
  removeListener(event: 'drain', listener: () => void): unknown;
}

/** Await each send before sending the next event or finishing the response. */
export class BoundedSseWriter {
  private readonly pending: string[] = [];
  private pendingBytes = 0;
  private blocked?: Promise<void>;
  private wake?: () => void;
  private closed = false;
  private finishing = false;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly response: SseResponse,
    private readonly maxPendingBytes: number,
    private readonly onOverflow: () => void,
  ) {
    response.once('close', () => this.close());
  }

  send(event: unknown): void | Promise<void> {
    return this.sendFrame(`data: ${JSON.stringify(event)}\n\n`);
  }

  comment(value: string): void | Promise<void> {
    return this.sendFrame(`: ${value}\n\n`);
  }

  private sendFrame(frame: string): void | Promise<void> {
    if (this.closed || this.finishing) return;
    const bytes = Buffer.byteLength(frame);
    if (bytes > this.maxPendingBytes) return this.writeLargeFrame(frame);
    if (this.blocked) {
      if (this.pendingBytes + bytes > this.maxPendingBytes) { this.overflow(); return; }
      this.pending.push(frame);
      this.pendingBytes += bytes;
      return;
    }
    if (!this.response.write(frame)) this.waitForDrain();
  }

  /** An answer or checkpoint can be larger than the slow-reader queue. Keep it one SSE event. */
  private async writeLargeFrame(frame: string): Promise<void> {
    const chunkSize = Math.max(2, Math.min(16_384, Math.floor(this.maxPendingBytes / 3)));
    for (let start = 0; start < frame.length;) {
      while (this.blocked) {
        this.startDrainDeadline();
        await this.blocked;
      }
      if (this.closed) return;
      let end = Math.min(start + chunkSize, frame.length);
      // Node encodes each write separately. Keep a supplementary character in one chunk.
      const lastUnit = frame.charCodeAt(end - 1);
      if (end < frame.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--;
      if (!this.response.write(frame.slice(start, end))) this.waitForDrain();
      start = end;
    }
  }

  finish(): void {
    if (this.closed || this.finishing) return;
    this.finishing = true;
    if (!this.blocked) { this.response.end(); return; }
    this.startDrainDeadline();
  }

  private startDrainDeadline(): void {
    if (this.deadline) return;
    this.deadline = setTimeout(() => this.overflow(), 30_000);
    this.deadline.unref?.();
  }

  private waitForDrain(): void {
    this.blocked = new Promise(resolve => { this.wake = resolve; });
    this.response.once('drain', this.drain);
  }

  private readonly drain = (): void => {
    if (this.closed) return;
    this.releaseDrain();
    while (this.pending.length) {
      const frame = this.pending.shift()!;
      this.pendingBytes -= Buffer.byteLength(frame);
      if (!this.response.write(frame)) {
        this.waitForDrain();
        if (this.finishing) this.startDrainDeadline();
        return;
      }
    }
    if (this.finishing) {
      this.response.end();
    }
  };

  private releaseDrain(): void {
    clearTimeout(this.deadline);
    this.deadline = undefined;
    this.blocked = undefined;
    this.wake?.();
    this.wake = undefined;
  }

  private overflow(): void {
    if (this.closed) return;
    this.close();
    try { this.onOverflow(); }
    finally { this.response.destroy(); }
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pending.length = 0;
    this.pendingBytes = 0;
    this.response.removeListener('drain', this.drain);
    this.releaseDrain();
  }
}
