import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserRuntime } from './browser-runtime.js';
import { ExecutionObserver } from './execution-observer.js';
import { VisualArtifactStore } from './visual-artifact-store.js';
import { targetIdFor } from './browser-protocol.js';
import { defaultBrowserEngine } from './browser-engine.js';

const continueTargetId = targetIdFor({ index: 0, role: 'button', name: 'Continue' });

function createRuntime() {
  const clicks: number[] = [];
  const locatorSelectors: string[] = [];
  const gotoUrls: string[] = [];
  let launches = 0;
  let currentUrl = '';
  const observer = new ExecutionObserver(() => 100);
  const runtime = new BrowserRuntime({
    observer,
    artifacts: new VisualArtifactStore(),
    launch: async () => {
      launches++;
      return {
        newContext: async () => ({
          newPage: async () => ({
            goto: async (url: string) => { gotoUrls.push(url); currentUrl = url; },
            screenshot: async () => Buffer.from('frame'),
            title: async () => 'Test page',
            url: () => currentUrl,
            context: () => ({ close: async () => undefined }),
            evaluate: async () => ({ text: 'Welcome', elements: [{ index: 0, role: 'button', name: 'Continue', href: undefined, bounds: { x: 10, y: 10, width: 80, height: 30 }, visible: true, enabled: true }] }),
            locator: (selector: string) => {
              locatorSelectors.push(selector);
              return { nth: (index: number) => ({ click: async () => { clicks.push(index); }, fill: async () => undefined, press: async () => undefined }) };
            },
            waitForTimeout: async () => undefined,
          }),
          close: async () => undefined,
        }),
        close: async () => undefined,
      };
    },
    resolveLaunch: async () => ({}),
  });
  return { runtime, clicks, locatorSelectors, gotoUrls, getLaunches: () => launches, observer };
}

const owner = { scope: 'conversation' as const, ownerId: 'session-a' };

test('opens a browser and returns a compact snapshot with stable target references', async () => {
  const { runtime } = createRuntime();
  const result = await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });

  assert.match(result, /revision: 1/);
  assert.match(result, new RegExp(`\\[${continueTargetId}\\] button: Continue`));
  assert.match(result, /bounds=10,10,80x30/);
});

test('reuses the active browser and observation when open navigates again', async () => {
  const { runtime, gotoUrls, getLaunches, observer } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test/first' });
  const id = observer.listActive(owner.scope, owner.ownerId)[0]?.id;

  const result = await runtime.execute({ ...owner, action: 'open', url: 'https://example.test/second' });

  assert.equal(observer.listActive(owner.scope, owner.ownerId)[0]?.id, id);
  assert.equal(getLaunches(), 1);
  assert.deepEqual(gotoUrls, ['https://example.test/first', 'https://example.test/second']);
  assert.match(result, /revision: 2/);
});

function createSlowOpenRuntime() {
  const observer = new ExecutionObserver();
  const opened: string[] = [];
  const navigations: string[] = [];
  const closed: string[] = [];
  const firstOpen = Promise.withResolvers<void>();
  const launch = Promise.withResolvers<void>();
  const snapshot = (url: string) => ({ url, title: '', text: '', targets: [] });
  const runtime = new BrowserRuntime({ observer, driver: {
    presentation: 'hidden',
    open: async ({ executionId, url }) => {
      opened.push(executionId);
      firstOpen.resolve();
      await launch.promise;
      return { snapshot: snapshot(url), session: {
        navigate: async next => { navigations.push(next); return snapshot(next); },
        inspect: async () => snapshot(url),
        act: async () => ({ snapshot: snapshot(url), outcome: 'completed' }),
        wait: async () => snapshot(url),
        drainEvents: async () => [],
        close: async () => { closed.push(executionId); },
      } };
    },
  } });
  return { observer, runtime, opened, navigations, closed, firstOpen, launch };
}

test('serializes concurrent opens for one browser owner and surface', async () => {
  const { observer, runtime, opened, navigations, firstOpen, launch } = createSlowOpenRuntime();
  const first = runtime.open({ ...owner, url: 'https://example.test/first' });
  await firstOpen.promise;
  const second = runtime.open({ ...owner, url: 'https://example.test/second' });
  launch.resolve();
  const [firstId, secondId] = await Promise.all([first, second]);
  assert.ok(firstId);
  assert.equal(firstId, secondId);
  assert.deepEqual(opened, [firstId]);
  assert.deepEqual(navigations, ['https://example.test/second']);
  assert.deepEqual(observer.listActive(owner.scope, owner.ownerId).map(item => item.id), [firstId]);
});

test('closing an opening browser releases its driver without reviving queued opens', async () => {
  const { observer, runtime, opened, closed, firstOpen, launch } = createSlowOpenRuntime();
  const first = runtime.open({ ...owner, url: 'https://example.test/first' });
  await firstOpen.promise;
  const second = runtime.open({ ...owner, url: 'https://example.test/second' });
  const id = opened[0];
  await assert.rejects(runtime.close(id, owner.scope, 'other-owner'), /browser execution not found/);
  const rejected = Promise.allSettled([first, second]);
  const closing = runtime.close(id, owner.scope, owner.ownerId);
  launch.resolve();
  await closing;

  assert.deepEqual((await rejected).map(outcome => outcome.status), ['rejected', 'rejected']);
  assert.deepEqual(closed, [id]);
  assert.deepEqual(observer.listActive(owner.scope, owner.ownerId), []);
  assert.equal(observer.get(id)?.status, 'cancelled');
  assert.notEqual(await runtime.open({ ...owner, url: 'https://example.test/reopen' }), id);
});

test('closing an opening browser stays cancelled when its driver fails to open', async () => {
  const { observer, runtime, opened, firstOpen, launch } = createSlowOpenRuntime();
  const first = runtime.open({ ...owner, url: 'https://example.test/slow' });
  const rejected = assert.rejects(first, /browser action aborted/);
  await firstOpen.promise;
  const id = opened[0];
  const closing = runtime.close(id, owner.scope, owner.ownerId);
  launch.reject(new Error('fixture navigation timed out'));
  await Promise.all([closing, rejected]);
  assert.equal(observer.get(id)?.status, 'cancelled');
});

test('shutdown stops admission and closes a late browser before settling its execution', async () => {
  const { observer, runtime, opened, closed, firstOpen, launch } = createSlowOpenRuntime();
  const opening = runtime.open({ ...owner, url: 'https://example.test/slow' });
  const rejected = assert.rejects(opening, /browser action aborted/);
  await firstOpen.promise;
  const shutdown = runtime.shutdown();
  await assert.rejects(runtime.open({ ...owner, url: 'https://example.test/new' }), /shutting down/);
  launch.resolve();
  await Promise.all([shutdown, rejected]);
  assert.deepEqual(closed, opened);
  assert.equal(observer.get(opened[0])?.status, 'cancelled');
  assert.equal(observer.get(opened[0])?.promoted, true);
});

test('shutdown records an unconfirmed close before the persistence budget runs', async () => {
  const { observer, runtime, opened, closed, firstOpen, launch } = createSlowOpenRuntime();
  const opening = runtime.open({ ...owner, url: 'https://example.test/slow' });
  const rejected = assert.rejects(opening, /browser action aborted/);
  await firstOpen.promise;
  await assert.rejects(runtime.shutdown(5), /browser shutdown timed out/);
  await rejected;
  assert.equal(observer.get(opened[0])?.status, 'failed');
  assert.equal(observer.get(opened[0])?.errorCode, 'BROWSER_SHUTDOWN_TIMEOUT');
  launch.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(closed, opened);
  assert.equal(observer.get(opened[0])?.status, 'failed');
});

test('shutdown closes after admitted input and discards queued input', async () => {
  const observer = new ExecutionObserver();
  const entered = Promise.withResolvers<void>();
  const finishInput = Promise.withResolvers<void>();
  const order: string[] = [];
  const snapshot = { url: 'https://example.test/', title: '', text: '', targets: [] };
  const runtime = new BrowserRuntime({ observer, driver: {
    presentation: 'embedded-visible',
    async open() { return { snapshot, session: {
      navigate: async () => snapshot, inspect: async () => snapshot, wait: async () => snapshot,
      drainEvents: async () => [],
      act: async ({ key }) => {
        order.push(key!); entered.resolve(); await finishInput.promise;
        return { snapshot, outcome: 'completed' };
      },
      close: async () => { order.push('close'); },
    } }; },
  } });
  const id = await runtime.open({ ...owner, url: snapshot.url });
  const first = runtime.execute({ ...owner, action: 'press', key: 'Enter', revision: 1 });
  await entered.promise;
  const queued = assert.rejects(runtime.execute({ ...owner, action: 'press', key: 'Tab', revision: 2 }), /shutting down/);
  const stopping = runtime.shutdown();
  assert.deepEqual(order, ['Enter']);
  finishInput.resolve();
  await Promise.all([first, queued, stopping]);
  assert.deepEqual(order, ['Enter', 'close']);
  assert.equal(observer.get(id)?.status, 'cancelled');
});

test('keeps browser surfaces separate inside the same conversation owner', async () => {
  const { runtime, getLaunches, observer } = createRuntime();

  await runtime.execute({ ...owner, surfaceId: 'research', action: 'open', url: 'https://example.test/research' });
  await runtime.execute({ ...owner, surfaceId: 'review', action: 'open', url: 'https://example.test/review' });

  assert.equal(observer.listActive(owner.scope, owner.ownerId).length, 2);
  assert.equal(getLaunches(), 2);
});

test('rejects a browser action when the page revision is stale', async () => {
  const { runtime, clicks } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });

  await assert.rejects(
    () => runtime.execute({ ...owner, action: 'click', targetId: continueTargetId, revision: 0 }),
    /stale browser revision/,
  );
  assert.deepEqual(clicks, []);
});

test('returns a fresh screenshot only for the current revision of the owned browser', async () => {
  const { runtime, observer } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });
  const capture = { ...owner, action: 'screenshot', revision: '1' };

  await assert.rejects(() => runtime.captureScreenshot({ ...capture, ownerId: 'other-session' }), /browser session not found/);
  await assert.rejects(() => runtime.captureScreenshot({ ...capture, revision: '0' }), /stale browser revision/);
  const shot = await runtime.captureScreenshot(capture);
  assert.deepEqual(shot.frame, Buffer.from('frame'));
  assert.match(shot.result, /revision: 1/);
  assert.match(shot.result, /frame: fresh/);
  await runtime.execute({ ...owner, action: 'inspect' });
  await assert.rejects(() => runtime.captureScreenshot(capture), /stale browser revision/);

  const id = observer.listActive(owner.scope, owner.ownerId)[0].id;
  await runtime.takeControl(id, owner.scope, owner.ownerId);
  await assert.rejects(() => runtime.captureScreenshot({ ...capture, revision: '3' }), /under human control/);
});

test('does not return a cached desktop frame as a fresh screenshot', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = { frame: Buffer.from('cached'), title: 'Shared page', url: 'https://shared.test', text: '', targets: [] };
  const runtime = new BrowserRuntime({ observer, driver: {
    open: async () => ({ snapshot, session: {
      navigate: async () => snapshot,
      inspect: async () => ({ ...snapshot, frameFresh: false }),
      act: async () => ({ snapshot, outcome: 'completed' as const }),
      wait: async () => snapshot,
      drainEvents: async () => [],
      close: async () => undefined,
    } }),
  } });
  await runtime.execute({ ...owner, action: 'open', url: snapshot.url });

  await assert.rejects(() => runtime.captureScreenshot({ ...owner, revision: '1' }), /could not capture a fresh browser screenshot/);
  assert.equal(observer.listActive(owner.scope, owner.ownerId)[0]?.viewerState?.revision, 1);
});

test('aborts an in-flight inspect without publishing a later revision', async () => {
  const observer = new ExecutionObserver(() => 100);
  let releaseInspect!: () => void;
  const blockedInspect = new Promise<never>(resolve => { releaseInspect = resolve as never; });
  const snapshot = { frame: Buffer.from('frame'), title: 'Slow page', url: 'https://slow.test', text: '', targets: [] };
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => blockedInspect,
          act: async () => ({ snapshot, outcome: 'completed' as const }),
          wait: async () => snapshot,
          drainEvents: async () => [],
          close: async () => undefined,
        },
      }),
    },
  });
  await runtime.execute({ ...owner, action: 'open', url: 'https://slow.test' });
  const controller = new AbortController();

  const pending = runtime.execute({ ...owner, action: 'inspect', signal: controller.signal });
  controller.abort();

  await assert.rejects(() => pending, /browser action aborted/);
  assert.equal(observer.listActive(owner.scope, owner.ownerId)[0]?.viewerState?.revision, 1);
  releaseInspect();
});

test('inspection waits for a cancelled browser action to finish at the driver', async () => {
  const started = Promise.withResolvers<void>();
  const settleAction = Promise.withResolvers<void>();
  const controller = new AbortController();
  const snapshot = { url: 'https://example.test', title: '', text: '', targets: [] };
  const order: string[] = [];
  const runtime = new BrowserRuntime({ driver: {
    presentation: 'hidden',
    open: async () => ({ snapshot, session: {
      navigate: async () => snapshot,
      inspect: async () => { order.push('inspected'); return snapshot; },
      act: async () => {
        started.resolve();
        await settleAction.promise;
        order.push('action settled');
        return { snapshot, outcome: 'completed' };
      },
      wait: async () => snapshot,
      drainEvents: async () => [],
      close: async () => undefined,
    } }),
  } });
  await runtime.open({ ...owner, url: snapshot.url });
  const click = runtime.execute({ ...owner, action: 'click_at', revision: 1, x: 1, y: 1, signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(click, /browser action aborted/);
  const inspect = runtime.execute({ ...owner, action: 'inspect' });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(order, []);
  } finally {
    settleAction.resolve();
    await inspect;
  }
  assert.deepEqual(order, ['action settled', 'inspected']);
});

test('resolves browser targets by their original interactive DOM index', async () => {
  const { runtime, clicks, locatorSelectors } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });

  await runtime.execute({ ...owner, action: 'click', targetId: continueTargetId, revision: 1 });

  assert.deepEqual(clicks, [0]);
  assert.equal(locatorSelectors.at(-1), 'a,button,input,textarea,select,[role="button"],[contenteditable="true"]');
});

test('does not let an agent operate a browser while a human controls it', async () => {
  const { runtime, observer } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });
  await runtime.takeControl(observer.listActive(owner.scope, owner.ownerId)[0].id, owner.scope, owner.ownerId);

  await assert.rejects(
    () => runtime.execute({ ...owner, action: 'inspect' }),
    /under human control/,
  );
});

test('records a human page change and rejects the agent until it inspects again', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = {
    frame: Buffer.from('frame'), title: 'Shared page', url: 'https://shared.test', text: '',
    targets: [{ id: continueTargetId, index: 0, role: 'button', name: 'Continue', visible: true, enabled: true }],
  };
  const events = [{ source: 'human' as const, type: 'input' as const, detail: 'input' }];
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      presentation: 'embedded-visible',
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => snapshot,
          act: async () => ({ snapshot, outcome: 'completed' as const }),
          wait: async () => snapshot,
          drainEvents: async () => events.splice(0),
          close: async () => undefined,
        },
      }),
    },
  });
  await runtime.execute({ ...owner, action: 'open', url: 'https://shared.test' });

  await assert.rejects(
    () => runtime.execute({ ...owner, action: 'click', targetId: continueTargetId, revision: 1 }),
    /changed outside agent control/,
  );

  const item = observer.listActive(owner.scope, owner.ownerId)[0];
  assert.equal(item?.viewerState?.revision, 2);
  assert.match(item?.viewerState?.summary ?? '', /Human input/);
});

test('does not invalidate an agent action for background page mutations', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = { frame: Buffer.from('frame'), title: 'Animated page', url: 'https://animated.test', text: '', targets: [] };
  const events = [{ source: 'page' as const, type: 'mutation' as const }];
  let actions = 0;
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => snapshot,
          act: async () => { actions += 1; return { snapshot, outcome: 'completed' as const }; },
          wait: async () => snapshot,
          drainEvents: async () => events.splice(0),
          close: async () => undefined,
        },
      }),
    },
  });
  await runtime.execute({ ...owner, action: 'open', url: 'https://animated.test' });

  await runtime.execute({ ...owner, action: 'press', key: 'Enter', revision: 1 });

  assert.equal(actions, 1);
  assert.equal(observer.listActive(owner.scope, owner.ownerId)[0]?.viewerState?.revision, 2);
});

test('existing-session open also requires inspect after a human page change', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = { frame: Buffer.from('frame'), title: 'Shared page', url: 'https://shared.test', text: '', targets: [] };
  const events = [{ source: 'human' as const, type: 'click' as const, detail: 'link' }];
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      presentation: 'embedded-visible',
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => snapshot,
          act: async () => ({ snapshot, outcome: 'completed' as const }),
          wait: async () => snapshot,
          drainEvents: async () => events.splice(0),
          close: async () => undefined,
        },
      }),
    },
  });
  await runtime.execute({ ...owner, action: 'open', url: 'https://shared.test' });

  await assert.rejects(
    () => runtime.execute({ ...owner, action: 'open', url: 'https://shared.test/next' }),
    /changed outside agent control/,
  );
});

test('a page reload invalidates old coordinates and an explicit open recovers the same session', async () => {
  const observer = new ExecutionObserver(() => 100);
  const artifacts = new VisualArtifactStore();
  const url = 'https://reload.test';
  const snapshot = { frame: Buffer.from('frame'), title: 'Reload page', url, text: '', targets: [],
    viewport: { width: 640, height: 480, scrollX: 0, scrollY: 0 } };
  const events = [{ source: 'page' as const, type: 'navigation' as const }];
  const runtime = new BrowserRuntime({
    observer, artifacts,
    driver: {
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => ({ ...snapshot, pageStatus: 'crashed' as const, frame: Buffer.alloc(0), frameFresh: false }),
          act: async () => { throw new Error('the old click must never be dispatched'); },
          wait: async () => snapshot,
          drainEvents: async () => events.splice(0),
          close: async () => undefined,
        },
      }),
    },
  });
  const id = await runtime.open({ ...owner, url });
  await assert.rejects(runtime.execute({ ...owner, action: 'click_at', x: 10, y: 20, revision: '1' }), /inspect required/);
  assert.equal(artifacts.get(id), undefined);
  const inspected = await runtime.execute({ ...owner, action: 'inspect' });
  assert.match(inspected, /page: crashed[\s\S]*frame: not captured/);

  const opened = await runtime.execute({ ...owner, action: 'open', url });
  assert.match(opened, new RegExp(`sessionId: ${id}`));
  assert.match(opened, /viewport: 640x480 CSS px/);
  assert.ok(artifacts.get(id));
});

test('human control publishes only after native acknowledgement and returning control refreshes the page', async () => {
  const observer = new ExecutionObserver(() => 100);
  const url = 'https://control.test';
  const snapshot = { title: 'Page', url, text: '', targets: [] };
  const calls: string[] = [];
  let confirm!: () => void;
  const native = new Promise<void>(resolve => { confirm = resolve; });
  const runtime = new BrowserRuntime({ observer, driver: {
    presentation: 'embedded-visible',
    open: async () => ({ snapshot, session: {
      setControl: async control => { calls.push(control); if (control === 'human') await native; },
      inspect: async () => { calls.push('inspect'); return snapshot; },
      navigate: async () => snapshot, wait: async () => snapshot, drainEvents: async () => [],
      act: async () => { calls.push('click'); return { snapshot, outcome: 'completed' }; },
      close: async () => {},
    } }),
  } });
  const id = await runtime.open({ ...owner, url });
  const handoff = runtime.takeControl(id, owner.scope, owner.ownerId);
  await Promise.resolve();
  assert.equal(observer.get(id)?.viewerState?.control, 'agent');
  const click = runtime.execute({ ...owner, action: 'click_at', x: 1, y: 1, revision: 1 });
  confirm();
  await handoff;
  await assert.rejects(click, /human control/);
  assert.equal(observer.get(id)?.viewerState?.control, 'human');
  await runtime.returnControl(id, owner.scope, owner.ownerId);
  assert.deepEqual(calls, ['human', 'agent', 'inspect']);
  assert.equal(observer.get(id)?.viewerState?.control, 'agent');
});

test('closes a human-controlled browser as cancelled instead of leaving it waiting', async () => {
  const { runtime, observer } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });
  await runtime.takeControl(observer.listActive(owner.scope, owner.ownerId)[0].id, owner.scope, owner.ownerId);
  await runtime.close(observer.listActive(owner.scope, owner.ownerId)[0].id, owner.scope, owner.ownerId);

  assert.deepEqual(observer.listActive(owner.scope, owner.ownerId), []);
});

test('coalesces overlapping browser close requests and accepts a late repeat', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = { frame: Buffer.from('frame'), title: 'Closing page', url: 'https://closing.test', text: '', targets: [] };
  let closeCalls = 0;
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      open: async () => ({
        snapshot,
        session: {
          navigate: async () => snapshot,
          inspect: async () => snapshot,
          act: async () => ({ snapshot, outcome: 'completed' as const }),
          wait: async () => snapshot,
          drainEvents: async () => [],
          close: async () => { closeCalls += 1; },
        },
      }),
    },
  });
  await runtime.execute({ ...owner, action: 'open', url: 'https://closing.test' });
  const id = observer.listActive(owner.scope, owner.ownerId)[0]!.id;

  await Promise.all([runtime.close(id, owner.scope, owner.ownerId), runtime.close(id, owner.scope, owner.ownerId)]);
  await runtime.close(id, owner.scope, owner.ownerId);

  assert.equal(closeCalls, 1);
  assert.deepEqual(observer.listActive(owner.scope, owner.ownerId), []);
});

test('does not expose browser close as an agent tool action', async () => {
  const { runtime } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test' });

  await assert.rejects(() => runtime.execute({ ...owner, action: 'close' }), /unsupported browser action/);
});

test('the UI can close a browser surface and reopen a fresh execution on the same surface', async () => {
  const { runtime, observer, getLaunches } = createRuntime();
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test/first' });
  const firstId = observer.listActive(owner.scope, owner.ownerId)[0]?.id;

  await runtime.close(firstId!, owner.scope, owner.ownerId);
  await runtime.execute({ ...owner, action: 'open', url: 'https://example.test/second' });
  const secondId = observer.listActive(owner.scope, owner.ownerId)[0]?.id;

  assert.notEqual(secondId, firstId);
  assert.equal(getLaunches(), 2);
});

test('uses an injected browser driver instead of launching Playwright directly', async () => {
  const observer = new ExecutionObserver(() => 100);
  const openInputs: unknown[] = [];
  const snapshot = { frame: Buffer.from('frame'), title: 'Driver page', url: 'https://driver.test', text: 'Driver content', targets: [] };
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      open: async (input: unknown) => {
        openInputs.push(input);
        return {
          snapshot,
          session: {
            navigate: async () => snapshot,
            inspect: async () => snapshot,
            act: async () => ({ snapshot, outcome: 'completed' as const }),
            wait: async () => snapshot,
            close: async () => undefined,
          },
        };
      },
    },
    launch: async () => { throw new Error('legacy Playwright launch should not run'); },
    resolveLaunch: async () => ({}),
  } as never);

  const result = await runtime.execute({ ...owner, action: 'open', url: 'https://driver.test' });

  assert.deepEqual(openInputs.map(input => {
    const value = input as { engine: string; url: string };
    return { engine: value.engine, url: value.url };
  }), [{ engine: defaultBrowserEngine(), url: 'https://driver.test' }]);
  assert.match(result, /title: Driver page/);
});

test('publishes a native presentation only when the injected driver explicitly supports it', async () => {
  const observer = new ExecutionObserver(() => 100);
  const snapshot = { frame: Buffer.from('frame'), title: 'Desktop page', url: 'https://desktop.test', text: '', targets: [] };
  const runtime = new BrowserRuntime({
    observer,
    driver: {
      presentation: 'embedded-visible',
      open: async () => ({ snapshot, session: { navigate: async () => snapshot, inspect: async () => snapshot, act: async () => ({ snapshot, outcome: 'completed' as const }), wait: async () => snapshot, close: async () => undefined } }),
    },
  } as never);

  await runtime.execute({ ...owner, action: 'open', url: 'https://desktop.test' });

  assert.equal(observer.listActive(owner.scope, owner.ownerId)[0]?.viewerState?.presentation, 'embedded-visible');
  assert.match(observer.listActive(owner.scope, owner.ownerId)[0]?.command ?? '', /^4torm Browser:/);
});

test('opens an embedded desktop browser without publishing an empty frame artifact', async () => {
  const observer = new ExecutionObserver(() => 100);
  const artifacts = new VisualArtifactStore();
  const emptySnapshot = { frame: Buffer.alloc(0), frameFresh: false, title: 'Desktop page', url: 'https://desktop.test', text: 'Ready', targets: [] };
  const runtime = new BrowserRuntime({
    observer,
    artifacts,
    driver: {
      presentation: 'embedded-visible',
      open: async () => ({
        snapshot: emptySnapshot,
        session: {
          navigate: async () => emptySnapshot,
          inspect: async () => emptySnapshot,
          act: async () => ({ snapshot: emptySnapshot, outcome: 'completed' as const }),
          wait: async () => emptySnapshot,
          drainEvents: async () => [],
          close: async () => undefined,
        },
      }),
    },
  });

  const result = await runtime.execute({ ...owner, action: 'open', url: 'https://desktop.test' });
  const item = observer.listActive(owner.scope, owner.ownerId)[0];

  assert.match(result, /title: Desktop page/);
  assert.equal(item?.viewerState?.presentation, 'embedded-visible');
  assert.equal(item?.viewerState?.frameUpdatedAt, undefined);
  assert.equal(artifacts.get(item!.id), undefined);
  await assert.rejects(() => runtime.captureScreenshot({ ...owner, revision: '1' }), /could not capture a fresh browser screenshot/);
});
