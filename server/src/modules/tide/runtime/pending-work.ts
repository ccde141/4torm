export class PendingWorkTracker {
  private readonly pending = new Set<Promise<unknown>>();

  track<T>(work: Promise<T>): Promise<T> {
    const tracked = work.finally(() => { this.pending.delete(tracked); });
    this.pending.add(tracked);
    return tracked;
  }

  async drain(): Promise<void> {
    const failures: unknown[] = [];
    while (this.pending.size > 0) {
      const outcomes = await Promise.allSettled([...this.pending]);
      for (const result of outcomes) if (result.status === 'rejected') failures.push(result.reason);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, '潮汐任务收尾失败');
  }
}
