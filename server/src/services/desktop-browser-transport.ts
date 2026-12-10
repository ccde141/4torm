import { randomUUID } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import type { BrowserEvent, BrowserSnapshot } from './browser-protocol.js';
import type { DesktopBrowserTransport } from './desktop-browser-driver.js';

type BridgeAction = 'open' | 'navigate' | 'inspect' | 'screenshot' | 'interact' | 'wait' | 'events' | 'close' | 'set-control';
type BridgeResponse = { id: string | null; ok: boolean; result?: unknown; error?: unknown };

export class DesktopBrowserTransportClient implements DesktopBrowserTransport {
  constructor(private readonly config: { endpoint: string; token: string; timeoutMs?: number }) {}

  async request(action: BridgeAction, payload: Record<string, unknown>): Promise<BrowserSnapshot | undefined> {
    const response = await this.send(action, payload);
    if (action === 'close') return undefined;
    if (action === 'set-control') {
      if (response.result !== payload.control) throw new Error('desktop browser did not confirm control');
      return undefined;
    }
    return decodeCapture(response.result);
  }

  async drainEvents(executionId: string): Promise<BrowserEvent[]> {
    const response = await this.send('events', { executionId });
    if (!Array.isArray(response.result)) throw new Error('desktop browser bridge returned invalid events');
    return response.result.map(value => decodeEvent(value));
  }

  private async send(action: BridgeAction, payload: Record<string, unknown>): Promise<BridgeResponse> {
    const id = randomUUID();
    const response = await requestBridge({
      endpoint: this.config.endpoint,
      timeoutMs: this.config.timeoutMs ?? defaultBridgeTimeoutMs(),
      body: JSON.stringify({ id, token: this.config.token, action, payload }) + '\n',
    });
    if (response.id !== id) throw new Error('desktop browser bridge request id does not match');
    if (!response.ok) throw new Error(typeof response.error === 'string' ? response.error : 'desktop browser bridge request failed');
    return response;
  }
}

function requestBridge(input: { endpoint: string; timeoutMs: number; body: string }): Promise<BridgeResponse> {
  validateEndpoint(input.endpoint);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(input.endpoint);
    let received = '';
    let settled = false;
    const settle = (error?: Error, response?: BridgeResponse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(response!);
    };
    socket.setEncoding('utf8');
    socket.setTimeout(input.timeoutMs, () => settle(new Error('desktop browser bridge request timed out')));
    socket.once('connect', () => socket.write(input.body));
    socket.on('data', chunk => {
      received += chunk;
      const newline = received.indexOf('\n');
      if (newline < 0) return;
      try { settle(undefined, parseResponse(received.slice(0, newline))); }
      catch (error) { settle(error as Error); }
    });
    socket.once('error', error => settle(error));
    socket.once('close', () => { if (!settled) settle(new Error('desktop browser bridge disconnected before responding')); });
  });
}

function defaultBridgeTimeoutMs(): number {
  const value = Number(process.env.FOURTORM_DESKTOP_BRIDGE_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : 30_000;
}

function validateEndpoint(endpoint: string): void {
  const valid = typeof endpoint === 'string' && !endpoint.includes('\0')
    && (process.platform === 'win32' ? endpoint.startsWith('\\\\.\\pipe\\')
      : path.isAbsolute(endpoint) && Buffer.byteLength(endpoint) <= 103);
  if (!valid) throw new Error('desktop browser bridge endpoint is invalid for this platform');
}

function parseResponse(value: string): BridgeResponse {
  let parsed: unknown;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('desktop browser bridge returned invalid JSON'); }
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as BridgeResponse).ok !== 'boolean') throw new Error('desktop browser bridge returned an invalid response');
  return parsed as BridgeResponse;
}

function decodeCapture(value: unknown): BrowserSnapshot {
  if (!value || typeof value !== 'object') throw new Error('desktop browser bridge returned no capture');
  const capture = value as { frame?: unknown; frameFresh?: unknown; frameError?: unknown; pageStatus?: unknown; generation?: unknown;
    viewport?: Partial<NonNullable<BrowserSnapshot['viewport']>> | null; title?: unknown; url?: unknown; text?: unknown; targets?: unknown };
  if ((capture.frame !== undefined && typeof capture.frame !== 'string') || typeof capture.title !== 'string' || typeof capture.url !== 'string' || typeof capture.text !== 'string' || !Array.isArray(capture.targets)) {
    throw new Error('desktop browser bridge returned an invalid capture');
  }
  const targets = capture.targets.map(target => {
    if (!target || typeof target !== 'object' || typeof (target as { id?: unknown }).id !== 'string' || typeof (target as { role?: unknown }).role !== 'string' || typeof (target as { name?: unknown }).name !== 'string') {
      throw new Error('desktop browser bridge returned invalid capture elements');
    }
    return target as BrowserSnapshot['targets'][number];
  });
  const { pageStatus, viewport, frameError } = capture;
  return { ...(typeof capture.frame === 'string' ? { frame: Buffer.from(capture.frame, 'base64') } : {}),
    title: capture.title, url: capture.url, text: capture.text, targets,
    ...(typeof capture.generation === 'number' && Number.isSafeInteger(capture.generation) ? { generation: capture.generation } : {}),
    ...(pageStatus === 'loading' || pageStatus === 'ready' || pageStatus === 'crashed' || pageStatus === 'failed' ? { pageStatus } : {}),
    ...(viewport && [viewport.width, viewport.height, viewport.scrollX, viewport.scrollY].every(Number.isFinite)
      ? { viewport: viewport as NonNullable<BrowserSnapshot['viewport']> } : {}),
    ...(typeof frameError === 'string' ? { frameError } : {}),
    ...(typeof capture.frameFresh === 'boolean' ? { frameFresh: capture.frameFresh } : {}) };
}

function decodeEvent(value: unknown): BrowserEvent {
  if (!value || typeof value !== 'object') throw new Error('desktop browser bridge returned invalid event');
  const event = value as Partial<BrowserEvent>;
  if (!['agent', 'human', 'page'].includes(event.source ?? '') || !['navigation', 'click', 'input', 'change', 'focus', 'mutation'].includes(event.type ?? '')) {
    throw new Error('desktop browser bridge returned invalid event');
  }
  return { source: event.source!, type: event.type!, ...(typeof event.detail === 'string' ? { detail: event.detail } : {}) };
}
