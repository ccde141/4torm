import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { clearConvectionRoomDrafts } from './convection-composer-drafts';
const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { useConvectionSessionRuntime } = await import('./useConvectionSessionRuntime');
const { useConvectionController } = await import('./useConvectionController');
css.deregister();

test('reopening during speech preserves history, snapshot prefix and subsequent tokens across a late status read', async t => {
  const dom = new JSDOM('<main></main>', { url: 'https://meeting.test' });
  const feeds = new Map<string, MockSource>();
  class MockSource {
    onmessage?: (event: { data: string }) => void;
    constructor(url: string) {
      feeds.set(url, this);
    }
    send(event: object) { this.onmessage?.({ data: JSON.stringify(event) }); }
    close() {}
  }
  const env = { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage,
    location: dom.window.location, EventSource: MockSource, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const room = { id: 'qa', title: 'test', participantAgentIds: ['a'], chairAgentId: 'b' };
  let resolveStatus!: (value: Response) => void;
  const delayedStatus = new Promise<Response>(resolve => { resolveStatus = resolve; });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (input.endsWith('/qa/status')) { reads++; return delayedStatus; }
    if (input.endsWith('/convection/list')) return Response.json([room]);
    return Response.json([]);
  });
  localStorage.setItem('convection_active_id', 'qa');
  const container = dom.window.document.querySelector('main')!;
  const root = createRoot(container);
  function Room() {
    const room = useConvectionSessionRuntime({});
    return createElement('output', null, room.msgs.map(m => m.content).join('|'));
  }
  try {
    await act(async () => { root.render(createElement(LocaleProvider, { children: createElement(Room) })); });
    const feed = feeds.get('/api/convection/events?sessionId=qa');
    assert.ok(feed);
    assert.equal(reads, 1);
    await act(async () => {
      feed.send({ type: 'snapshot', sessions: [room], live: { activeRound: { round: 'public', runId: 'r' },
        messages: [{ speaker: 'A', content: '前缀', complete: false }] },
        activeTranscript: { publicMessages: [{ speaker: '人类', content: '议题' }], chairMessages: [] } });
      feed.send({ type: 'round-event', sessionId: 'qa', runId: 'r', round: 'public',
        event: { type: 'token', agentId: 'a', label: 'A', chunk: '后缀' } });
    });
    assert.equal(container.textContent, '议题|前缀后缀');
    await act(async () => { resolveStatus(Response.json({ publicMessages: [{ speaker: '人类', content: '旧状态' }] })); });
    assert.equal(container.textContent, '议题|前缀后缀');
    assert.equal(reads, 1);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});

test('the public editor clears the draft and ignores a pending save when the selected room changes', async t => {
  const dom = new JSDOM('<main></main>', { url: 'https://meeting.test' });
  const env = { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage,
    location: dom.window.location, EventSource: class { close() {} }, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const rooms = ['room-a', 'room-b'].map(id => ({ id, title: id, participantAgentIds: ['a'], chairAgentId: 'b' }));
  const reply = Promise.withResolvers<Response>();
  const writes: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/invoke')) {
      writes.push(JSON.parse(String(init?.body)).input);
      return reply.promise;
    }
    if (input.includes('/observe')) return Response.json({ items: [] });
    if (input.endsWith('/convection/list')) return Response.json(rooms);
    if (input.endsWith('/status')) {
      const roomId = input.split('/').at(-2)!;
      return Response.json({ publicMessages: [{ recordId: `${roomId}-msg`, speaker: '人类', content: roomId }],
        chairMessages: [] });
    }
    return Response.json([]);
  });
  let view!: ReturnType<typeof useConvectionController>;
  function Room() {
    view = useConvectionController({});
    return null;
  }
  const root = createRoot(dom.window.document.querySelector('main')!);
  try {
    await act(async () => root.render(createElement(LocaleProvider, { children: createElement(Room) })));
    await act(async () => view.loadSession('room-a'));
    await act(async () => view.handleStartEdit('room-a-msg'));
    await act(async () => view.setEditMsgContent('A draft'));
    let saving!: Promise<void>;
    await act(async () => { saving = view.handleSaveEdit(); });
    await act(async () => view.loadSession('room-b'));
    assert.equal(view.editingMessageId, null);
    await act(async () => view.handleSaveEdit());
    await act(async () => { reply.resolve(Response.json({ ok: true })); await saving; });
    assert.deepEqual(writes, [{ sessionId: 'room-a', content: 'A draft', messageId: 'room-a-msg' }]);
    assert.deepEqual(view.msgs.map(message => message.content), ['room-b']);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});

test('room list restores every room and follows other speakers without requesting transcripts or replaying stale lists', async t => {
  const dom = new JSDOM('<main></main>', { url: 'https://meeting.test' });
  const feeds = new Map<string, Feed>();
  class Feed {
    onmessage?: (event: { data: string }) => void;
    constructor(url: string) { feeds.set(url, this); }
    send(event: object) { this.onmessage?.({ data: JSON.stringify(event) }); }
    close() {}
  }
  const env = { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage,
    location: dom.window.location, EventSource: Feed, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const rooms = ['observed', 'other'].map(id => ({ id, title: id, participantAgentIds: ['a', 'b'], chairAgentId: 'c' }));
  const round = { runId: 'run-b', round: 'public', startedAt: '2026-12-07T00:00:00Z' };
  const plan = { runId: round.runId, mode: 'round', state: 'running', roundIndex: 1,
    totalRounds: 1, currentStepIndex: 0, steps: [{ agentId: 'a', roundIndex: 1, state: 'speaking' }] };
  let delayed: ReturnType<typeof Promise.withResolvers<Response>> | undefined;
  let listReads = 0;
  const detailReads: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/convection/list')) { listReads++; return delayed ? delayed.promise : Response.json(rooms); }
    if (url.endsWith('/status')) { detailReads.push(url); return Response.json({ publicMessages: [], chairMessages: [] }); }
    if (url.includes('/observe')) return Response.json({ items: [] });
    return Response.json([]);
  });
  localStorage.setItem('convection_active_id', 'observed');
  let view!: ReturnType<typeof useConvectionSessionRuntime>;
  function Room() { view = useConvectionSessionRuntime({}); return null; }
  const root = createRoot(dom.window.document.querySelector('main')!);
  try {
    await act(async () => root.render(createElement(LocaleProvider, { children: createElement(Room) })));
    const feed = feeds.get('/api/convection/events?sessionId=observed')!;
    await act(async () => feed.send({ type: 'snapshot', sessions: [rooms[0], { ...rooms[1],
      activeRound: round, runPlan: plan }] }));
    const other = () => view.sessions.find(room => room.id === 'other')!;
    assert.equal(other().runPlan?.steps[0].agentId, 'a');
    const atSnapshot = listReads;
    const activity = (runPlan: object | null, activeRound: object | null) =>
      ({ type: 'room-activity-changed', sessionId: 'other', activeRound, runPlan });
    const next = { ...plan, steps: [{ ...plan.steps[0], agentId: 'b' }] };
    await act(async () => feed.send(activity(next, round)));
    assert.equal(other().runPlan?.steps[0].agentId, 'b');
    assert.equal(listReads, atSnapshot);
    assert.equal(view.plan, null);
    delayed = Promise.withResolvers<Response>();
    await act(async () => feed.send({ type: 'session-changed', sessionId: 'other' }));
    await act(async () => feed.send(activity(null, null)));
    await act(async () => { delayed!.resolve(Response.json([rooms[0], { ...rooms[1],
      title: 'Renamed', runPlan: plan, activeRound: round }])); });
    delayed = undefined;
    assert.equal(other().title, 'Renamed');
    assert.equal(other().runPlan, null);
    assert.equal(other().activeRound, null);
    assert.ok(detailReads.every(url => url.endsWith('/observed/status')));
    delayed = Promise.withResolvers<Response>();
    const beforeNewRoom = listReads;
    const newRoomActivity = { ...activity(null, { ...round, round: 'chair' }), sessionId: 'new-room' };
    await act(async () => { feed.send(newRoomActivity); feed.send(newRoomActivity); });
    assert.equal(listReads, beforeNewRoom + 1);
    await act(async () => delayed!.resolve(Response.json([...rooms, { ...rooms[1], id: 'new-room' }])));
    assert.equal(view.sessions.find(room => room.id === 'new-room')?.activeRound?.round, 'chair');
    delayed = Promise.withResolvers<Response>();
    await act(async () => feed.send({ type: 'session-changed', sessionId: 'other' }));
    await act(async () => view.loadSession('other'));
    const newFeed = feeds.get('/api/convection/events?sessionId=other')!;
    await act(async () => newFeed.send({ type: 'snapshot', sessions: rooms }));
    await act(async () => {
      feed.send(activity(next, round));
      delayed!.resolve(Response.json([]));
    });
    assert.equal(other().runPlan ?? null, null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});

test('public and chair composer drafts survive switching and remounting, including rejected or delayed sends', async t => {
  const dom = new JSDOM('<main></main>', { url: 'https://meeting.test' });
  dom.window.confirm = () => true;
  const feeds = new Map<string, Feed>();
  class Feed {
    onmessage?: (event: { data: string }) => void;
    constructor(url: string) { feeds.set(url, this); }
    send(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
    close() {}
  }
  const env = { document: dom.window.document, window: dom.window, localStorage: dom.window.localStorage,
    location: dom.window.location, EventSource: Feed, IS_REACT_ACT_ENVIRONMENT: true,
    alert: () => {} };
  for (const [key, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  let rooms = ['draft-a', 'draft-b'].map(id => ({ id, title: id, participantAgentIds: ['a'], chairAgentId: 'b' }));
  const firstSend = Promise.withResolvers<Response>();
  const sends: string[] = [];
  let rejectDelete = true;
  let disconnectedRound: 'public' | 'chair' | undefined;
  function roundResponse(round: 'public' | 'chair', accepted = true): Response {
    return new Response(`data: {"type":"round-start","round":"${round}","runId":"ask"}\n\n`
      + (accepted ? 'data: {"type":"input-accepted"}\n\ndata: {"type":"done"}\n\n' : ''));
  }
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/speak') || input.endsWith('/chair')) {
      sends.push(JSON.parse(String(init?.body)).message);
      if (sends.length === 1) return firstSend.promise;
      if (sends.length === 2 || sends.length === 3 || sends.at(-1) === 'Rejected queue draft') {
        return Response.json({ error: 'Rejected' }, { status: 403 });
      }
      const round = input.endsWith('/speak') ? 'public' : 'chair';
      return roundResponse(round, disconnectedRound !== round);
    }
    if (input.endsWith('/invoke')) {
      if (rejectDelete) return Response.json({ error: 'Rejected' }, { status: 409 });
      rooms = rooms.filter(room => room.id !== 'draft-a');
      return Response.json({ ok: true });
    }
    if (input.includes('/observe')) return Response.json({ items: [] });
    if (input.endsWith('/convection/list')) return Response.json(rooms);
    if (input.endsWith('/status')) return Response.json({
      publicMessages: [{ speaker: '人类', content: 'Unrelated message', runId: 'other-round' }],
      chairMessages: disconnectedRound === 'chair' ? [{ role: 'user', runId: 'ask', content: 'New private draft' }] : [],
    });
    return Response.json([]);
  });
  let view!: ReturnType<typeof useConvectionController>;
  function Room() {
    view = useConvectionController({});
    return null;
  }
  const root = createRoot(dom.window.document.querySelector('main')!);
  const renderRoom = (key: string) => root.render(createElement(LocaleProvider, { children: createElement(Room, { key }) }));
  try {
    await act(async () => renderRoom('first'));
    await act(async () => view.loadSession('draft-a'));
    await act(async () => {
      view.setInput('Public A');
      view.setCInput('Private A');
    });
    await act(async () => view.loadSession('draft-b'));
    assert.equal(view.input, '');
    assert.equal(view.cInput, '');
    await act(async () => view.setInput('Public B'));
    await act(async () => renderRoom('second'));
    assert.equal(view.activeId, 'draft-b');
    assert.equal(view.input, 'Public B');
    assert.equal(view.cInput, '');
    await act(async () => view.loadSession('draft-a'));
    assert.equal(view.input, 'Public A');
    assert.equal(view.cInput, 'Private A');

    let sending!: Promise<void>;
    await act(async () => { sending = view.handleSpeak(); });
    await act(async () => view.handleSpeak());
    assert.equal(sends.length, 1);
    await act(async () => view.setInput('New public edit'));
    await act(async () => {
      firstSend.resolve(roundResponse('public'));
      await sending;
    });
    assert.equal(view.input, 'New public edit');
    assert.equal(view.cInput, 'Private A');
    await act(async () => view.handleSpeak());
    await act(async () => view.handleChair());
    assert.equal(view.input, 'New public edit');
    assert.equal(view.cInput, 'Private A');
    await act(async () => view.handleChair());
    assert.equal(view.cInput, '');
    await act(async () => view.setCInput('New private draft'));
    await act(async () => view.handleSpeak());
    assert.equal(view.input, '');
    assert.equal(view.cInput, 'New private draft');
    assert.deepEqual(sends, ['Public A', 'New public edit', 'Private A', 'Private A', 'New public edit']);

    disconnectedRound = 'public';
    await act(async () => view.setInput('Recover the uncommitted message'));
    await act(async () => view.handleSpeak());
    assert.equal(view.input, 'Recover the uncommitted message');
    assert.equal(view.cInput, 'New private draft');
    disconnectedRound = 'chair';
    await act(async () => view.handleChair());
    assert.equal(view.cInput, '', 'a matching saved user message confirms a lost acceptance frame');
    await act(async () => view.setCInput('Later private draft'));

    const feed = feeds.get('/api/convection/events?sessionId=draft-a')!;
    await act(async () => feed.send({ type: 'round-start', sessionId: 'draft-a', round: 'public',
      runId: 'prior-round', message: 'External speaker' }));
    for (const queued of ['Rejected queue draft', 'Next queue draft']) {
      await act(async () => view.setInput(queued));
      await act(async () => { await view.handleSpeak(); });
    }
    await act(async () => view.setInput('Still editing'));
    await act(async () => feed.send({ type: 'round-end', sessionId: 'draft-a', round: 'public',
      runId: 'prior-round', status: 'completed' }));
    assert.equal(view.input, 'Rejected queue draft\nNext queue draft\nStill editing');
    assert.deepEqual(view.queue, []);
    assert.equal(sends.at(-1), 'Rejected queue draft');

    disconnectedRound = undefined;
    await act(async () => feed.send({ type: 'round-start', sessionId: 'draft-a', round: 'public',
      runId: 'successful-round', message: 'External speaker' }));
    for (const queued of ['First fast queue message', 'Second fast queue message']) {
      await act(async () => view.setInput(queued));
      await act(async () => { await view.handleSpeak(); });
    }
    await act(async () => feed.send({ type: 'round-end', sessionId: 'draft-a', round: 'public',
      runId: 'successful-round', status: 'completed' }));
    assert.deepEqual(sends.slice(-2), ['First fast queue message', 'Second fast queue message']);
    assert.deepEqual(view.queue, []);

    await act(async () => view.setInput('Recover the uncommitted message'));
    await act(async () => feed.send({ type: 'round-start', sessionId: 'draft-a', round: 'public',
      runId: 'external-round', message: 'External speaker' }));
    assert.equal(view.busy, true);
    await act(async () => { await view.handleSpeak(); });
    assert.deepEqual(view.queue, ['Recover the uncommitted message']);
    await act(async () => view.setInput('Newer unfinished message'));
    const sentCount = sends.length;
    await act(async () => view.loadSession('draft-b'));
    assert.equal(view.input, 'Public B');
    await act(async () => view.loadSession('draft-a'));
    assert.equal(view.input, 'Recover the uncommitted message\nNewer unfinished message');
    assert.deepEqual(view.queue, []);
    assert.equal(sends.length, sentCount, 'returning to an idle room must not silently replay its abandoned queue');

    const newFeed = feeds.get('/api/convection/events?sessionId=draft-a')!;
    await act(async () => newFeed.send({ type: 'round-start', sessionId: 'draft-a', round: 'public',
      runId: 'before-remount', message: 'External speaker' }));
    await act(async () => view.setInput('Queued before remount'));
    await act(async () => { await view.handleSpeak(); });
    await act(async () => view.setInput('Draft before remount'));
    await act(async () => renderRoom('third'));
    assert.equal(view.input, 'Queued before remount\nDraft before remount');
    assert.deepEqual(view.queue, []);
    assert.equal(sends.length, sentCount);

    await act(async () => view.handleDelete('draft-a'));
    assert.equal(view.cInput, 'Later private draft');
    rejectDelete = false;
    await act(async () => view.handleDelete('draft-a'));
    assert.equal(view.composerDrafts.has('draft-a'), false);
    assert.equal(view.composerDrafts.get('draft-b')?.public?.text, 'Public B');
  } finally {
    await act(async () => root.unmount());
    clearConvectionRoomDrafts('draft-a');
    clearConvectionRoomDrafts('draft-b');
    dom.window.close();
  }
});
