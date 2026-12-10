/** A socket close alone cannot establish that the execution completed. */
export class StreamTerminal {
  private state: 'open' | 'done' | 'error' = 'open';
  private outcome: 'completed' | 'waiting' | 'aborted' | undefined;

  observe(type: string, status?: unknown): void {
    if (type === 'done') {
      this.state = 'done';
      if (status === 'completed' || status === 'waiting' || status === 'aborted') this.outcome = status;
    }
    else if (type === 'error') this.state = 'error';
  }

  get aborted(): boolean { return this.outcome === 'aborted'; }
  get failed(): boolean { return this.state === 'error'; }

  assertClosed(aborted: boolean): void {
    if (!aborted && this.state === 'open') {
      throw new Error('流式连接在收到完成事件前关闭');
    }
  }
}

export function interruptedStreamContent(partial: string, reason: string): string {
  const notice = `(连接中断: ${reason})`;
  return partial ? `${partial}\n\n${notice}` : notice;
}
