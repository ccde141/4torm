import { clearTimeout, setTimeout } from 'node:timers';
import { normalizeBrowserEngine, type BrowserEngine } from './browser-engine.js';
import type { BrowserDriver, BrowserDriverSession } from './browser-driver.js';
import type { BrowserSnapshot } from './browser-protocol.js';
import type { ObservationScope } from './execution-observation-contract.js';
import { executionObserver, type ExecutionObserver } from './execution-observer.js';
import { PlaywrightBrowserDriver, type BrowserLauncher, type BrowserLaunchResolver } from './playwright-browser-driver.js';
import { createBrowserDriverFromEnvironment } from './browser-driver-factory.js';
import { visualArtifactStore, type VisualArtifactStore } from './visual-artifact-store.js';

type BrowserEntry = { id: string; scope: ObservationScope; ownerId: string; surfaceId: string; session: BrowserDriverSession;
  revision: number; generation?: number; viewport?: BrowserSnapshot['viewport']; needsInspect?: boolean;
  control: 'agent' | 'human'; controlUnconfirmed?: boolean; preview?: Promise<void>; previewRevision?: number };

export interface BrowserRuntimeInput {
  scope: ObservationScope;
  ownerId: string;
  surfaceId?: string;
  action: string;
  url?: string;
  targetId?: string;
  x?: string | number;
  y?: string | number;
  text?: string;
  key?: string;
  revision?: string | number;
  engine?: BrowserEngine;
  signal?: AbortSignal;
}

type CurrentBrowserInput = Pick<BrowserRuntimeInput, 'scope' | 'ownerId' | 'surfaceId' | 'revision' | 'signal'>;

interface BrowserOpening {
  scope: ObservationScope;
  ownerId: string;
  controller: AbortController;
  ready: Promise<{ id: string; snapshot: string } | undefined>;
}

interface BrowserRuntimeDeps {
  observer?: ExecutionObserver;
  artifacts?: VisualArtifactStore;
  driver?: BrowserDriver;
  launch?: BrowserLauncher;
  resolveLaunch?: BrowserLaunchResolver;
}

export class BrowserRuntime {
  private readonly entries = new Map<string, BrowserEntry>();
  private readonly activeBySurface = new Map<string, string>();
  private readonly opening = new Map<string, BrowserOpening>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly closing = new Map<string, Promise<void>>();
  private shutdownPromise?: Promise<void>;
  private readonly observer: ExecutionObserver;
  private readonly artifacts: VisualArtifactStore;
  private readonly driver: BrowserDriver;

  constructor(deps: BrowserRuntimeDeps = {}) {
    this.observer = deps.observer ?? executionObserver;
    this.artifacts = deps.artifacts ?? visualArtifactStore;
    this.driver = deps.driver ?? new PlaywrightBrowserDriver({ launch: deps.launch, resolveLaunch: deps.resolveLaunch });
  }

  async execute(input: BrowserRuntimeInput): Promise<string> {
    this.assertAccepting();
    throwIfAborted(input.signal);
    const action = parseAction(input.action);
    if (action === 'open') return (await this.openSession(input)).snapshot;
    return this.withAgentControl(input, action !== 'inspect', async entry => {
      if (action === 'inspect') return this.capture(entry, 'Page inspected', 'agent', await abortable(entry.session.inspect(), input.signal));
      if (action === 'wait') return this.wait(entry, input);
      return this.act(entry, action, input);
    });
  }

  async captureScreenshot(input: CurrentBrowserInput): Promise<{ result: string; frame: Buffer }> {
    this.assertAccepting();
    throwIfAborted(input.signal);
    const entry = this.requireCurrent(input.scope, input.ownerId, input.surfaceId);
    this.assertAgentControl(entry);
    this.assertRevision(entry, input.revision);
    if (this.queues.has(entry.id)) throw new Error('browser action in progress; inspect again after it settles');
    const session = entry.session;
    const snapshot = await abortable(session.screenshot ? session.screenshot() : session.inspect(), input.signal);
    this.assertAccepting();
    this.require(entry.id, input.scope, input.ownerId);
    this.assertAgentControl(entry);
    this.assertRevision(entry, input.revision);
    if (this.queues.has(entry.id) || entry.generation !== snapshot.generation ||
      JSON.stringify(entry.viewport) !== JSON.stringify(snapshot.viewport)) {
      throw new Error(`browser changed during screenshot; inspect required\n${formatSnapshot(entry, snapshot)}`);
    }
    if (snapshot.frameFresh === false || !snapshot.frame?.length) {
      throw new Error(`could not capture a fresh browser screenshot\n${formatSnapshot(entry, snapshot)}`);
    }
    // The screenshot describes the inspected revision. A read does not consume it.
    this.artifacts.publish(entry.id, 'image/png', snapshot.frame);
    const viewer = this.observer.get(entry.id)?.viewerState;
    if (viewer) this.observer.updateViewer(entry.id, { ...viewer, frameUpdatedAt: Date.now() });
    return { result: formatSnapshot(entry, snapshot), frame: snapshot.frame };
  }

  private withAgentControl<T>(input: CurrentBrowserInput, requireRevision: boolean, task: (entry: BrowserEntry) => Promise<T>): Promise<T> {
    throwIfAborted(input.signal);
    const entry = this.requireCurrent(input.scope, input.ownerId, input.surfaceId);
    return this.enqueue(entry.id, input.signal, async () => {
      this.assertAccepting();
      this.require(entry.id, input.scope, input.ownerId);
      const changedExternally = await this.syncExternalChanges(entry, input.signal);
      this.assertAccepting();
      this.assertAgentControl(entry);
      if (requireRevision) {
        if (changedExternally) throw new Error('browser changed outside agent control; inspect required');
        this.assertRevision(entry, input.revision);
      }
      return task(entry);
    });
  }

  async takeControl(id: string, scope: ObservationScope, ownerId: string): Promise<void> {
    await this.transferControl(id, scope, ownerId, 'human');
  }

  async open(input: Omit<BrowserRuntimeInput, 'action'>): Promise<string> {
    return (await this.openSession({ ...input, action: 'open' })).id;
  }

  async returnControl(id: string, scope: ObservationScope, ownerId: string): Promise<void> {
    await this.transferControl(id, scope, ownerId, 'agent');
  }

  private async transferControl(id: string, scope: ObservationScope, ownerId: string, control: 'agent' | 'human'): Promise<void> {
    this.assertAccepting();
    const entry = this.require(id, scope, ownerId);
    await this.enqueue(id, undefined, async () => {
      this.assertAccepting();
      this.require(id, scope, ownerId);
      if (entry.control === control && !entry.controlUnconfirmed) return;
      if (!entry.session.setControl && this.driver.presentation === 'embedded-visible') {
        throw new Error('desktop browser driver cannot confirm native input control');
      }
      entry.controlUnconfirmed = true;
      await entry.session.setControl?.(control);
      if (control === 'human') {
        entry.control = control;
        entry.controlUnconfirmed = false;
        entry.revision += 1;
        this.observer.updateViewer(id, { ...this.observer.get(id)?.viewerState, control,
          revision: entry.revision, summary: 'Human is controlling this surface' });
        return;
      }
      // Check the updated page after revoking native input, before any Agent action can run.
      await entry.session.drainEvents();
      const snapshot = await entry.session.inspect();
      entry.control = control;
      entry.controlUnconfirmed = false;
      this.capture(entry, 'Control returned to agent', control, snapshot);
    });
  }

  async refresh(id: string, scope: ObservationScope, ownerId: string): Promise<void> {
    this.assertAccepting();
    const entry = this.require(id, scope, ownerId);
    await this.enqueue(entry.id, undefined, async () => {
      this.assertAccepting();
      if (this.entries.get(id) === entry) await this.syncExternalChanges(entry);
    });
    this.refreshPreview(entry);
  }

  async close(id: string, scope?: ObservationScope, ownerId?: string): Promise<void> {
    const opening = this.opening.get(id);
    const entry = this.entries.get(id);
    const owned = entry ?? opening;
    if (!owned) return;
    if (scope && ownerId && (owned.scope !== scope || owned.ownerId !== ownerId)) throw new Error('browser execution not found');
    if (!entry && opening) {
      this.observer.requestCancellation(id);
      opening.controller.abort();
      await opening.ready;
      return;
    }
    if (!entry) return;
    const existing = this.closing.get(id);
    if (existing) return existing;
    const closing = this.enqueue(entry.id, undefined, async () => { await this.closeEntry(entry); });
    this.closing.set(entry.id, closing);
    try { await closing; }
    finally { if (this.closing.get(entry.id) === closing) this.closing.delete(entry.id); }
  }

  shutdown(timeoutMs = 8_000): Promise<void> {
    this.shutdownPromise ??= this.drainSessions(timeoutMs);
    return this.shutdownPromise;
  }

  private async drainSessions(timeoutMs: number): Promise<void> {
    const ids = [...new Set([...this.opening.keys(), ...this.entries.keys()])];
    if (!ids.length) return;
    ids.forEach(id => this.observer.promote(id));
    const closing = Promise.allSettled(ids.map(id => this.close(id)));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([closing, new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      })]);
      if (!result) {
        for (const id of ids) this.observer.finish(id, { status: 'failed', error: '浏览器关闭未确认',
          errorCode: 'BROWSER_SHUTDOWN_TIMEOUT', errorKind: 'timeout' });
        throw new Error(`browser shutdown timed out after ${timeoutMs} ms`);
      }
      const failures = result.flatMap(close => close.status === 'rejected' ? [close.reason] : []);
      if (failures.length) throw new AggregateError(failures, 'could not close all browsers');
    } finally { clearTimeout(timer); }
  }

  private assertAccepting(): void {
    if (this.shutdownPromise) throw new Error('browser runtime is shutting down');
  }

  private async openSession(input: BrowserRuntimeInput): Promise<{ id: string; snapshot: string }> {
    this.assertAccepting();
    throwIfAborted(input.signal);
    if (!input.url) throw new Error('browser open requires url');
    const surfaceId = normalizeSurfaceId(input.surfaceId);
    const key = ownerKey(input.scope, input.ownerId, surfaceId);
    const existingId = this.activeBySurface.get(key);
    if (existingId) {
      const opening = this.opening.get(existingId);
      if (opening && !await abortable(opening.ready, input.signal)) throw abortedError();
      const entry = this.require(existingId, input.scope, input.ownerId);
      const snapshot = await this.enqueue(entry.id, input.signal, async () => {
        this.assertAccepting();
        this.require(entry.id, input.scope, input.ownerId);
        const changedExternally = await this.syncExternalChanges(entry, input.signal, 'human');
        this.assertAccepting();
        this.assertAgentControl(entry);
        if (changedExternally) throw new Error('browser changed outside agent control; inspect required');
        this.assertKnownOutcome(entry);
        const snapshot = await this.awaitMutation(entry, input.signal, entry.session.navigate(input.url!));
        return this.capture(entry, 'Page loaded', 'agent', snapshot);
      });
      return { id: entry.id, snapshot };
    }
    const engine = normalizeBrowserEngine(input.engine);
    if (!engine) throw new Error('Unsupported browser engine');
    const label = this.driver.presentation === 'embedded-visible'
      ? '4torm Browser'
      : engine === 'system-edge' ? 'Microsoft Edge' : 'Playwright Chromium';
    const run = this.observer.start({ scope: input.scope, ownerId: input.ownerId, surfaceId, command: `${label}: ${input.url}`, kind: 'browser', viewer: 'browser' });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    input.signal?.addEventListener('abort', cancel, { once: true });
    this.activeBySurface.set(key, run.id);
    const ready = this.finishOpening(run.id, surfaceId, engine, input, controller.signal).finally(() => {
      input.signal?.removeEventListener('abort', cancel);
      this.opening.delete(run.id);
      if (!this.entries.has(run.id) && this.activeBySurface.get(key) === run.id) this.activeBySurface.delete(key);
    });
    this.opening.set(run.id, { scope: input.scope, ownerId: input.ownerId, controller, ready });
    const result = await abortable(ready, controller.signal);
    if (!result) throw abortedError();
    return result;
  }

  private async finishOpening(
    id: string, surfaceId: string, engine: BrowserEngine, input: BrowserRuntimeInput, signal: AbortSignal,
  ): Promise<{ id: string; snapshot: string } | undefined> {
    try {
      const opened = await this.driver.open({ executionId: id, engine, url: input.url! }).catch(error => {
        if (!signal.aborted) throw error;
        return undefined;
      });
      if (!opened || signal.aborted) {
        await opened?.session.close();
        this.observer.finish(id, { status: 'cancelled' });
        return;
      }
      const entry: BrowserEntry = { id, scope: input.scope, ownerId: input.ownerId, surfaceId, session: opened.session, revision: 0, control: 'agent' };
      this.entries.set(entry.id, entry);
      const snapshot = this.capture(entry, 'Page loaded', 'agent', opened.snapshot);
      this.refreshPreview(entry);
      return { id, snapshot };
    } catch (error) {
      this.observer.finish(id, { status: 'failed', error: (error as Error).message });
      throw error;
    }
  }

  private async wait(entry: BrowserEntry, input: BrowserRuntimeInput): Promise<string> {
    const ms = Number(input.text ?? 500);
    if (!Number.isInteger(ms) || ms < 1 || ms > 10_000) throw new Error('browser wait accepts 1-10000 milliseconds');
    return this.capture(entry, `Waited ${ms}ms`, 'agent', await abortable(entry.session.wait(ms), input.signal));
  }

  private async act(entry: BrowserEntry, action: 'click' | 'click_at' | 'type' | 'press', input: BrowserRuntimeInput): Promise<string> {
    const result = await this.awaitMutation(entry, input.signal, entry.session.act({
      action,
      targetId: input.targetId,
      x: input.x === undefined ? undefined : Number(input.x),
      y: input.y === undefined ? undefined : Number(input.y),
      text: input.text,
      key: input.key,
    }));
    const snapshot = this.capture(entry, `Page ${action} ${result.outcome}`, 'agent', result.snapshot);
    this.refreshPreview(entry);
    return snapshot;
  }

  private async awaitMutation<T>(entry: BrowserEntry, signal: AbortSignal | undefined, operation: Promise<T>): Promise<T> {
    try {
      // Enqueue rejects the caller promptly on abort. Keep the surface reserved
      // until the driver settles so an inspection cannot confirm the old state.
      const result = await operation;
      throwIfAborted(signal);
      return result;
    } catch (error) {
      entry.needsInspect = true;
      throw error;
    }
  }

  private capture(entry: BrowserEntry, summary: string, control: 'agent' | 'human', snapshot: BrowserSnapshot): string {
    const frame = snapshot.frameFresh !== false && snapshot.frame?.length ? snapshot.frame : undefined;
    const pageUnavailable = snapshot.pageStatus && snapshot.pageStatus !== 'ready';
    const pageChanged = snapshot.generation !== entry.generation;
    if (frame) this.artifacts.publish(entry.id, 'image/png', frame);
    else if (pageUnavailable || pageChanged) this.artifacts.remove(entry.id);
    entry.generation = snapshot.generation;
    entry.viewport = snapshot.viewport;
    entry.needsInspect = false;
    entry.revision += 1;
    const presentation = this.driver.presentation;
    const frameUpdatedAt = frame ? Date.now() : !pageUnavailable && !pageChanged
      ? this.observer.get(entry.id)?.viewerState?.frameUpdatedAt : undefined;
    this.observer.updateViewer(entry.id, {
      control,
      revision: entry.revision,
      summary: pageUnavailable ? `${summary} · ${snapshot.pageStatus}` : snapshot.title ? `${summary}: ${snapshot.title}` : summary,
      ...(frameUpdatedAt !== undefined ? { frameUpdatedAt } : {}),
      ...(presentation ? { presentation } : {}),
    });
    return formatSnapshot(entry, snapshot);
  }

  private refreshPreview(entry: BrowserEntry): void {
    if (this.shutdownPromise || !entry.session.screenshot || entry.preview || entry.previewRevision === entry.revision || this.entries.get(entry.id) !== entry) return;
    const revision = entry.revision;
    entry.preview = entry.session.screenshot().then(snapshot => {
      if (this.entries.get(entry.id) !== entry || entry.revision !== revision ||
        snapshot.generation !== entry.generation || !snapshot.frame?.length || snapshot.frameFresh === false) return;
      this.artifacts.publish(entry.id, 'image/png', snapshot.frame);
      entry.previewRevision = revision;
      const viewer = this.observer.get(entry.id)?.viewerState;
      if (viewer) this.observer.updateViewer(entry.id, { ...viewer, frameUpdatedAt: Date.now() });
    }).catch(() => { /* Preview is optional. The screenshot tool returns its own errors. */ })
      .finally(() => { entry.preview = undefined; });
  }

  private async closeEntry(entry: BrowserEntry): Promise<void> {
    let failure: Error | undefined;
    try {
      await entry.session.close();
    } catch (error) {
      failure = error as Error;
    } finally {
      this.entries.delete(entry.id);
      const key = ownerKey(entry.scope, entry.ownerId, entry.surfaceId);
      if (this.activeBySurface.get(key) === entry.id) this.activeBySurface.delete(key);
      this.artifacts.remove(entry.id);
      this.observer.finish(entry.id, failure ? { status: 'failed', error: failure.message } : { status: 'cancelled' });
    }
    if (failure) throw failure;
  }

  private async syncExternalChanges(entry: BrowserEntry, signal?: AbortSignal, source?: 'human'): Promise<boolean> {
    const events = (await abortable(entry.session.drainEvents(), signal)).filter(event =>
      event.source === 'human' || (!source && event.source === 'page' &&
        (event.type === 'navigation' || (event.type === 'mutation' && event.detail === 'viewport changed'))));
    if (!events.length) return false;
    const event = events.at(-1)!;
    this.capture(entry, `${event.source === 'human' ? 'Human' : 'Page'} ${event.type}`, entry.control,
      await abortable(entry.session.inspect(), signal));
    return true;
  }

  private requireCurrent(scope: ObservationScope, ownerId: string, surfaceId?: string): BrowserEntry {
    const id = this.activeBySurface.get(ownerKey(scope, ownerId, normalizeSurfaceId(surfaceId)));
    if (!id) throw new Error('browser session not found');
    return this.require(id, scope, ownerId);
  }

  private require(id: string, scope: ObservationScope, ownerId: string): BrowserEntry {
    const entry = this.entries.get(id);
    if (!entry || entry.scope !== scope || entry.ownerId !== ownerId) throw new Error('browser execution not found');
    return entry;
  }

  private assertAgentControl(entry: BrowserEntry): void {
    if (entry.controlUnconfirmed) throw new Error('browser control is unconfirmed; complete the control transfer first');
    if (entry.control === 'human') throw new Error('browser is under human control');
  }

  private assertRevision(entry: BrowserEntry, value: BrowserRuntimeInput['revision']): void {
    this.assertKnownOutcome(entry);
    if (Number(value) !== entry.revision) throw new Error(`stale browser revision: expected ${entry.revision}`);
  }

  private assertKnownOutcome(entry: BrowserEntry): void {
    if (entry.needsInspect) throw new Error('previous browser action did not confirm its outcome; inspect required');
  }

  private async enqueue<T>(id: string, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    this.queues.set(id, current);
    const run = (async () => {
      await previous;
      try { throwIfAborted(signal); return await task(); }
      finally { release(); if (this.queues.get(id) === current) this.queues.delete(id); }
    })();
    return abortable(run, signal);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortedError();
}

function abortedError(): Error {
  return new Error('browser action aborted');
}

function abortable<T>(operation: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  throwIfAborted(signal);
  if (!signal) return operation;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const settle = (callback: (value: T) => void, value: T) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      callback(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      reject(error);
    };
    const abort = () => fail(abortedError());
    signal.addEventListener('abort', abort, { once: true });
    operation.then(value => settle(resolve, value), fail);
  });
}

const validActions = new Set(['open', 'inspect', 'click', 'click_at', 'type', 'press', 'wait']);

function parseAction(value: string): 'open' | 'inspect' | 'click' | 'click_at' | 'type' | 'press' | 'wait' {
  if (!validActions.has(value)) throw new Error('unsupported browser action');
  return value as ReturnType<typeof parseAction>;
}

function ownerKey(scope: ObservationScope, ownerId: string, surfaceId: string): string {
  return JSON.stringify([scope, ownerId, surfaceId]);
}

function normalizeSurfaceId(value: string | undefined): string {
  return value?.trim().slice(0, 64) || 'primary';
}

function formatSnapshot(entry: BrowserEntry, snapshot: BrowserSnapshot): string {
  const { viewport } = snapshot;
  const frame = !snapshot.frame?.length ? 'not captured' : snapshot.frameFresh === false ? 'previous' : 'fresh';
  const lines = [`sessionId: ${entry.id}`, `revision: ${entry.revision}`, `url: ${snapshot.url}`,
    snapshot.pageStatus ? `page: ${snapshot.pageStatus}` : '',
    viewport ? `viewport: ${viewport.width}x${viewport.height} CSS px; scroll: ${viewport.scrollX},${viewport.scrollY}${viewport.dpr ? `; DPR: ${viewport.dpr}` : ''}` : '',
    `frame: ${frame}${snapshot.frameError ? ` (${snapshot.frameError})` : ''}`,
    snapshot.title ? `title: ${snapshot.title}` : '', snapshot.text ? `text: ${snapshot.text}` : '']
    .filter(Boolean);
  for (const target of snapshot.targets) {
    const rect = target.bounds;
    const bounds = rect ? ` bounds=${rect.x},${rect.y},${rect.width}x${rect.height}` : '';
    const offscreen = rect && viewport && (rect.x >= viewport.width || rect.y >= viewport.height
      || rect.x + rect.width <= 0 || rect.y + rect.height <= 0);
    lines.push(`[${target.id}] ${target.role}: ${target.name || '(unnamed)'}${bounds}${offscreen ? ' (offscreen)' : ''}`);
  }
  return lines.join('\n');
}

export const browserRuntime = new BrowserRuntime({ driver: createBrowserDriverFromEnvironment() });
