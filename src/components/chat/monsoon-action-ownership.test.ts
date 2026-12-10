import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider, useLocale } from '../../i18n/LocaleContext';
import type { ChatSession } from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import { useMonsoonActions } from './useMonsoonActions';
import { useMonsoonImages } from './useMonsoonImages';
import { useMonsoonComposerDrafts } from './useMonsoonComposerDrafts';
import { useSessionList } from './useSessionList';
import { useStreamRunners } from './useStreamRunners';
import { forgetSessionModel, writeSessionModel } from './session-model-choice';

const hooks = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { MonsoonSidebar } = await import('./MonsoonSidebar');
hooks.deregister();

const agent = { id: 'agent-a', name: 'Fixture', model: 'provider:default' } as Agent;
const instant = '2026-01-01T00:00:00Z';

test('Monsoon restores only text under its original owner and removes an accepted draft', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  const root = createRoot(dom.window.document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let composer!: ReturnType<typeof useMonsoonComposerDrafts>;
  function Fixture({ id }: { id: string }) {
    const current = useMonsoonComposerDrafts(agent.id, id);
    useEffect(() => { composer = current; }, [current]);
    return null;
  }
  const render = (id: string, mount: number) => act(async () => root.render(createElement(Fixture, { id, key: mount })));
  await render('first', 1);
  await act(async () => {
    composer.setInput('  第一行\n第二行 ');
    composer.update(composer.ownerKey, draft => ({ ...draft, imageError: 'transient' }));
  });
  await render('second', 2);
  assert.equal(composer.draft.text, '');
  await render('first', 3);
  assert.equal(composer.draft.text, '  第一行\n第二行 ');
  assert.equal(composer.draft.imageError, '');
  await act(async () => composer.clearSubmitted(composer.ownerKey, composer.draft));
  await render('first', 4);
  assert.equal(composer.draft.text, '');
});

function session(id: string, model: string): ChatSession {
  return { id, agentId: agent.id, agentName: agent.name, title: 'Fixture', titleManual: true, model,
    revision: 1, messageRevision: 1, systemPrompt: '', createdAt: instant, updatedAt: instant, messages: [] };
}

function useFixture() {
  const [model, setModel] = useState('');
  const [messages, setMessagesState] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const selectedAgentIdRef = useRef<string | null>(agent.id);
  const messagesRef = useRef<ChatMessage[]>([]);
  const { t } = useLocale();
  const setMessages = useCallback((next: ChatMessage[]) => {
    messagesRef.current = next;
    setMessagesState(next);
  }, []);
  const runners = useStreamRunners(() => activeSessionIdRef.current, setMessages, setStreaming);
  const sessions = useSessionList(agent, model, () => {}, setMessages, setStreaming, setModel, runners, undefined,
    () => instant);
  useEffect(() => { activeSessionIdRef.current = sessions.activeSessionId; }, [sessions.activeSessionId]);
  const composer = useMonsoonComposerDrafts(agent.id, sessions.activeSessionId);
  const { draft: { text: input }, setInput } = composer;
  const images = useMonsoonImages(false, composer);
  const actions = useMonsoonActions({ selectedAgent: agent, selectedModel: model, activeSessionId: sessions.activeSessionId,
    streaming, input, messages, setMessages, setStreaming, messagesRef, selectedAgentIdRef, activeSessionIdRef,
    runners, sessions, images, composer, translate: t,
    human: { busy: false, pending: [] } as Parameters<typeof useMonsoonActions>[0]['human'],
    scroll: { prepareOutgoing() {}, forgetOutgoing() {} } as Parameters<typeof useMonsoonActions>[0]['scroll'],
    taskboard: { applyAgent() {} } as Parameters<typeof useMonsoonActions>[0]['taskboard'],
  });
  return { model, input, setInput, sessions, actions, images, composer, messages };
}

for (const savedPreference of [false, true]) test(`session and run ownership during a delayed read (${savedPreference})`, async t => {
  const first: ChatSession = { ...session(`agent-a-first-${savedPreference}`, 'provider:model-a'), tier: 'A',
    updatedAt: '2026-01-03T00:00:00Z' };
  const second: ChatSession = { ...session(`agent-a-second-${savedPreference}`, 'provider:model-b'), tier: 'A' };
  let savedSecond = second;
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
  Object.defineProperty(dom.window, 'matchMedia', { value: () => ({ matches: true }) });
  let finishImageRead: (() => void) | undefined;
  class DeferredFileReader {
    result = 'data:image/png;base64,YWJj';
    onload?: () => void;
    readAsDataURL() { finishImageRead = () => this.onload?.(); }
  }
  const globals = { window: dom.window, document: dom.window.document, location: dom.window.location,
    localStorage: dom.window.localStorage, requestAnimationFrame: dom.window.requestAnimationFrame,
    FileReader: DeferredFileReader,
    IS_REACT_ACT_ENVIRONMENT: true };
  const original = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  t.after(() => {
    forgetSessionModel(second.id);
    dom.window.close();
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  if (savedPreference) writeSessionModel(second.id, 'provider:chosen');

  const detail = Promise.withResolvers<Response>();
  const stream = Promise.withResolvers<Response>();
  let stopResponse = Promise.withResolvers<Response>();
  let secondReads = 0;
  const acknowledged: string[] = [];
  const visits = new Map<string, string>();
  let sent: { sessionId: string; model: string } | undefined;
  let stoppingSession: string | undefined;
  let rejectNextSave = false;
  let loseNextSaveReceipt = false;
  let failReadAfterLostReceipt = false;
  let failNextRead = false;
  const creation = Promise.withResolvers<Response>();
  const alerts: string[] = [];
  const previousAlert = globalThis.alert;
  globalThis.alert = detail => { alerts.push(String(detail)); };
  t.after(() => { globalThis.alert = previousAlert; });
  let delayedSave: PromiseWithResolvers<void> | undefined;
  t.mock.method(globalThis, 'fetch', async (request: string, init?: RequestInit) => {
    const route = new URL(request, 'http://localhost').pathname;
    if (route === '/api/conversation/chat') {
      sent = JSON.parse(String(init?.body));
      return stream.promise;
    }
    if (route === '/api/collaboration/invoke') {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.method, 'stopRun');
      stoppingSession = body.input.sessionId;
      return stopResponse.promise;
    }
    if (route.endsWith('/input-preview')) return Response.json(null);
    if (route.endsWith('/open')) {
      const id = route.split('/').at(-2)!;
      const previousOpenedAt = visits.get(id);
      const lastOpenedAt = previousOpenedAt ? '2026-01-02T00:00:00Z' : instant;
      visits.set(id, lastOpenedAt);
      return Response.json({ id, agentId: agent.id, tier: 'A', previousOpenedAt, lastOpenedAt,
        organizationRevision: previousOpenedAt ? 2 : 1 });
    }
    if (route.endsWith('/read')) {
      acknowledged.push(route.split('/').at(-2)!);
      return Response.json({ ...JSON.parse(String(init?.body)), unreadCount: 0 });
    }
    if (route === '/api/conversation/sessions/agent-a') return Response.json([first, savedSecond]);
    if (route === '/api/conversation/sessions' && init?.method === 'POST') return creation.promise;
    if (init?.method === 'PUT') {
      if (rejectNextSave) {
        rejectNextSave = false;
        return new Response('Could not save', { status: 503 });
      }
      const value = JSON.parse(String(init.body)).session as ChatSession;
      const saved = { ...value, revision: (value.revision ?? 0) + 1,
        messageRevision: (value.messageRevision ?? 0) + 1, updatedAt: '2026-01-04T00:00:00Z' };
      if (delayedSave) await delayedSave.promise;
      if (saved.id === second.id) savedSecond = saved;
      if (loseNextSaveReceipt) {
        loseNextSaveReceipt = false;
        failNextRead = failReadAfterLostReceipt;
        throw new TypeError('Connection dropped after save');
      }
      return Response.json(saved);
    }
    if (route.endsWith(`/${first.id}`)) return Response.json(first);
    if (route.endsWith(`/${second.id}`)) {
      if (failNextRead) {
        failNextRead = false;
        throw new TypeError('Could not confirm session');
      }
      return ++secondReads === 1 ? detail.promise : Response.json(savedSecond);
    }
    if (route.startsWith('/api/conversation/sessions/agent-a/')) return new Response(null, { status: 404 });
    assert.fail(`Unexpected request ${route}`);
  });

  let view!: ReturnType<typeof useFixture>;
  function Fixture() {
    const render = useFixture();
    useEffect(() => { view = render; }, [render]);
    return createElement(MonsoonSidebar, {
      agents: [agent], selectedAgent: agent, sessions: render.sessions.sessions,
      hasDraft: render.composer.hasDraft,
      agentIndicators: new Map(), sessionIndicators: new Map(), activeSessionId: render.sessions.activeSessionId,
      selectAgent: render.sessions.selectAgent, selectSession: render.sessions.selectSession,
      newSession: render.sessions.newSession, setSessionTier() {}, branchSession() {}, deleteSession() {},
    });
  }
  const root = createRoot(dom.window.document.querySelector('#root')!);
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const row = (id: string) => dom.window.document.querySelector(`[data-presence-key="${id}"]`)!;
  const ordered = () => [...dom.window.document.querySelectorAll<HTMLElement>('[data-presence-scope="sessions"]')]
    .map(element => element.dataset.presenceKey);
  try {
    await act(async () => root.render(createElement(LocaleProvider, null, createElement(Fixture))));
    await act(async () => view.sessions.refreshSessions(agent));
    await act(async () => { await view.sessions.selectSession(first.id); await settle(); });
    assert.equal(view.model, first.model);
    await act(async () => { await view.sessions.selectSession(first.id); await settle(); });
    assert.deepEqual(acknowledged, [first.id, first.id], 'a click on the already open session acknowledges new work');
    assert.equal(visits.get(first.id), instant, 'clicking the same session does not replace its last visit');
    await act(async () => {
      view.setInput('Keep this in the first conversation');
      view.images.reattach(agent.id, first.id, [{ id: 'retained-image', name: 'draft.png', mimeType: 'image/png', size: 123 }]);
    });
    let imageRead: Promise<void> | undefined;
    await act(async () => {
      imageRead = view.images.addFiles([new dom.window.File(['abc'], 'selected.png', { type: 'image/png' })]);
      await settle();
    });
    assert.equal(row(first.id).querySelector('.composer-draft-label')?.textContent, '[草稿]');
    await act(async () => { row(second.id).querySelector('button')!.click(); await settle(); });
    await act(async () => { finishImageRead?.(); await imageRead; });
    assert.equal(secondReads, 1);
    assert.deepEqual(ordered(), [first.id, second.id], 'opening an older session does not move it up');
    assert.equal(row(second.id).querySelector('time')?.dateTime, second.updatedAt);
    assert.deepEqual(acknowledged, [first.id, first.id], 'leaving a session never acknowledges its next completion');
    assert.equal(view.model, savedPreference ? 'provider:chosen' : '');
    assert.equal(view.input, '', 'the next conversation starts with its own input');
    assert.deepEqual(view.images.drafts, []);
    await act(async () => view.setInput('Keep on unsuccessful send'));
    rejectNextSave = true;
    await act(async () => { await view.actions.send(); await settle(); });
    assert.equal(view.input, 'Keep on unsuccessful send');
    assert.equal(row(second.id).querySelector('.composer-draft-label')?.textContent, '[草稿]');
    assert.deepEqual(view.messages, [], 'a rejected write leaves the text only in its draft');
    assert.equal(sent, undefined);
    await act(async () => view.setInput('Persisted before connection dropped'));
    loseNextSaveReceipt = true;
    failReadAfterLostReceipt = savedPreference;
    await act(async () => { await view.actions.send(); await settle(); });
    if (savedPreference) {
      assert.equal(view.input, 'Persisted before connection dropped', 'unchecked content remains recoverable');
      await act(async () => { await view.actions.send(); await settle(); });
    }
    assert.equal(view.input, '', 'a verified durable message must not be offered for duplicate send');
    assert.deepEqual(view.messages.filter(message => message.role === 'user').map(message => message.content),
      ['Persisted before connection dropped']);
    assert.equal(sent, undefined, 'checking save status never resends the turn');
    await act(async () => view.setInput('Send in the selected conversation'));
    if (savedPreference) delayedSave = Promise.withResolvers<void>();
    await act(async () => { await view.actions.send(); await settle(); });
    if (delayedSave) {
      assert.equal(sent, undefined);
      await act(async () => view.setInput('Revising while the message is being saved'));
      await act(async () => view.setInput('Send in the selected conversation'));
      await act(async () => { delayedSave?.resolve(); await settle(); });
      assert.equal(view.input, 'Send in the selected conversation', 'a repeated edit is distinct from the submitted draft');
    }
    assert.equal(sent?.sessionId, second.id);
    assert.equal(row(second.id).querySelector('.composer-draft-label')?.textContent, delayedSave ? '[草稿]' : undefined);
    assert.equal(row(first.id).querySelector('.composer-draft-label')?.textContent, '[草稿]');
    assert.equal(sent?.model, savedPreference ? 'provider:chosen' : second.model);
    assert.deepEqual(ordered(), [second.id, first.id], 'the persisted message promotes its session before the model replies');
    assert.equal(row(second.id).querySelector('time')?.dateTime, savedSecond.updatedAt);

    await act(async () => view.actions.stop());
    assert.equal(stoppingSession, second.id);
    await act(async () => {
      stopResponse.resolve(Response.json({ error: 'Current stop failed' }, { status: 409 }));
      await settle();
    });
    assert.equal(view.actions.stopError, 'Current stop failed');
    stopResponse = Promise.withResolvers<Response>();
    await act(async () => view.actions.stop());
    await act(async () => { await view.sessions.selectSession(first.id); await settle(); });
    await act(async () => {
      stopResponse.resolve(Response.json({ error: 'Background stop failed' }, { status: 409 }));
      detail.resolve(Response.json(second));
      delayedSave?.resolve();
      await settle();
    });
    assert.equal(view.sessions.activeSessionId, first.id);
    assert.equal(view.sessions.lastVisit?.previousOpenedAt, instant);
    assert.equal(view.model, first.model);
    assert.equal(view.actions.stopError, undefined);
    assert.equal(view.images.error, '');
    assert.equal(view.input, 'Keep this in the first conversation');
    assert.deepEqual(view.images.drafts.map(image => image.name), ['draft.png', 'selected.png'],
      'a file already being read belongs to the conversation where it was selected');
    if (!savedPreference) {
      await act(async () => { void view.sessions.newSession(); await settle(); });
      assert.equal(view.sessions.activeSessionId, first.id, 'a pending creation cannot capture an existing draft');
      await act(async () => view.setInput('Edited while the new session was being created'));
      await act(async () => {
        creation.resolve(new Response('Could not create', { status: 503 }));
        await settle();
      });
      assert.equal(alerts.length, 1);
      assert.equal(view.sessions.activeSessionId, first.id);
      assert.equal(view.input, 'Edited while the new session was being created');
      assert.deepEqual(ordered(), [second.id, first.id], 'a failed creation leaves no provisional row');
    }
  } finally {
    await act(async () => {
      detail.resolve(Response.json(second));
      stopResponse.resolve(Response.json({}));
      creation.resolve(new Response('Could not create', { status: 503 }));
      finishImageRead?.();
      stream.resolve(new Response('data: {"type":"done"}\n\n'));
      await settle();
      root.unmount();
    });
  }
});
