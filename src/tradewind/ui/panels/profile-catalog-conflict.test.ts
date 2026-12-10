import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../i18n/LocaleContext';

const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { ProfilePanel } = await import('./ProfilePanel');
hooks.deregister();

test('stale profile editing pauses at conflict until the operator refreshes the catalog', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const container = dom.window.document.querySelector('main')!;
  const root = createRoot(container);
  const originalRevision = 'a'.repeat(64);
  const freshRevision = 'b'.repeat(64);
  const profile = { id: 'p-1', name: '旧循环', cadence: { kind: 'relative', gapSec: 30 },
    overlap: 'skip', lapBound: null, carryOver: 'accumulate' };
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    const { method, input } = JSON.parse(String(init?.body));
    if (method === 'readWorkflowProfileCatalog') {
      return Response.json(writes.length === 0
        ? { workflowId: 'wf-1', profiles: [profile], revision: originalRevision }
        : { workflowId: 'wf-1', profiles: [{ ...profile, name: '统筹已更新' }], revision: freshRevision });
    }
    assert.equal(method, 'saveWorkflowProfiles');
    writes.push(input.expectedRevision);
    if (writes.length === 1) {
      return Response.json({ error: '循环配置已变化', errorCode: 'TRADEWIND_PROFILES_CONFLICT',
        errorKind: 'conflict' }, { status: 409 });
    }
    assert.equal(input.profiles[0].name, '统筹已更新');
    return Response.json({ revision: 'c'.repeat(64) });
  });
  const button = (selector: string) => {
    const element = container.querySelector<HTMLButtonElement>(selector);
    assert.ok(element, selector);
    return element;
  };
  try {
    await act(() => root.render(createElement(LocaleProvider, null, createElement(ProfilePanel, {
      visible: true, workflowId: 'wf-1', onClose() {}, onRun() {},
    }))));
    await act(() => button('.tw-profile__item-edit').click());
    await act(() => button('.tw-profile__save').click());
    assert.deepEqual(writes, [originalRevision]);
    assert.equal(button('.tw-profile__save').disabled, true);
    assert.match(container.querySelector('[role="status"]')?.textContent ?? '', /刷新/);

    await act(() => button('[role="status"] + button').click());
    assert.equal(container.querySelector('.tw-profile__form'), null);
    assert.match(container.textContent, /统筹已更新/);
    await act(() => button('.tw-profile__item-edit').click());
    await act(() => button('.tw-profile__save').click());
    assert.deepEqual(writes, [originalRevision, freshRevision]);
    assert.equal(container.querySelector('[role="status"]'), null);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
