import type { BrowserDriver, BrowserDriverSession } from './browser-driver.js';
import type { BrowserActionResult, BrowserEvent, BrowserSnapshot } from './browser-protocol.js';

export interface DesktopBrowserTransport {
  request(action: 'open' | 'navigate' | 'inspect' | 'screenshot' | 'interact' | 'wait' | 'close' | 'set-control', payload: Record<string, unknown>): Promise<BrowserSnapshot | undefined>;
  drainEvents(executionId: string): Promise<BrowserEvent[]>;
}

export class DesktopBrowserDriver implements BrowserDriver {
  readonly presentation = 'embedded-visible' as const;

  constructor(private readonly transport: DesktopBrowserTransport) {}

  async open(input: { executionId: string; engine: string; url: string }): Promise<{ session: BrowserDriverSession; snapshot: BrowserSnapshot }> {
    const snapshot = await this.request('open', { executionId: input.executionId, url: input.url });
    return { snapshot, session: new DesktopBrowserSession(this.transport, input.executionId, snapshot) };
  }

  private async request(action: 'open' | 'navigate' | 'inspect' | 'interact' | 'wait', payload: Record<string, unknown>): Promise<BrowserSnapshot> {
    const capture = await this.transport.request(action, payload);
    if (!capture) throw new Error(`desktop browser ${action} returned no capture`);
    return capture;
  }
}

class DesktopBrowserSession implements BrowserDriverSession {
  // 缓存最近一次抓取的 url：act 前不再额外做一次全页 inspect，避免重页面上动作的桥接往返翻倍。
  constructor(private readonly transport: DesktopBrowserTransport, private readonly executionId: string, private latest: BrowserSnapshot) {}

  async screenshot(): Promise<BrowserSnapshot> {
    const snapshot = await this.transport.request('screenshot', { executionId: this.executionId });
    if (!snapshot) throw new Error('desktop browser returned no screenshot state');
    return snapshot;
  }

  async setControl(control: 'agent' | 'human'): Promise<void> {
    await this.transport.request('set-control', { executionId: this.executionId, control });
  }

  navigate(url: string): Promise<BrowserSnapshot> {
    return this.request('navigate', { executionId: this.executionId, url });
  }

  inspect(): Promise<BrowserSnapshot> {
    return this.request('inspect', { executionId: this.executionId });
  }

  async act(input: { action: 'click' | 'click_at' | 'type' | 'press'; targetId?: string; x?: number; y?: number; text?: string; key?: string }): Promise<BrowserActionResult> {
    const beforeUrl = this.latest.url;
    const snapshot = await this.request('interact', { executionId: this.executionId, ...input,
      ...(this.latest.generation !== undefined ? { generation: this.latest.generation } : {}),
      ...(this.latest.viewport ? { viewport: this.latest.viewport } : {}),
    });
    return { snapshot, outcome: snapshot.url !== beforeUrl ? 'navigated' : input.action === 'click' || input.action === 'click_at' ? 'unchanged' : 'completed' };
  }

  wait(ms: number): Promise<BrowserSnapshot> {
    return this.request('wait', { executionId: this.executionId, ms });
  }

  drainEvents(): Promise<BrowserEvent[]> {
    return this.transport.drainEvents(this.executionId);
  }

  async close(): Promise<void> {
    await this.transport.request('close', { executionId: this.executionId });
  }

  private async request(action: 'navigate' | 'inspect' | 'interact' | 'wait', payload: Record<string, unknown>): Promise<BrowserSnapshot> {
    const capture = await this.transport.request(action, payload);
    if (!capture) throw new Error(`desktop browser ${action} returned no capture`);
    this.latest = capture;
    return capture;
  }
}
