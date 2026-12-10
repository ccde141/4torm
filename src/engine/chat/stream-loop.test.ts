import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';
import type { ChatSession } from '../../store/chat';
import type { Agent, ChatMessage } from '../../types';
import { runStreamLoop } from './streamLoop';
import { hasNewCompactionCheckpoint, requestMonsoonCompaction } from './manual-compaction';

const agent = {
  id: 'agent-a', name: '季风', role: '', status: 'idle', model: 'model-a', description: '',
  createdAt: 'now', updatedAt: 'now', tasksCompleted: 0,
} satisfies Agent;
const userMessage = {
  id: 'user-a', role: 'user', content: '开始', timestamp: 'now', agentId: agent.id,
} satisfies ChatMessage;
const session = {
  id: 'session-a', agentId: agent.id, agentName: agent.name, title: '测试', messages: [userMessage],
  model: agent.model, systemPrompt: '', createdAt: 'now', updatedAt: 'now',
} satisfies ChatSession;

test('a quiet open stream releases the runner from the matching completed run and restores the entire turn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const tools = Array.from({ length: 238 }, (_, i) => [
    { type: 'tool-call', tool: 'fixture', args: { i } },
    { type: 'tool-result', tool: 'fixture', result: String(i), ok: true },
  ]).flat();
  const reasoning = '推理'.repeat(200_000);
  const events = [{ type: 'reasoning', content: reasoning }, ...tools, { type: 'token', content: '部分' }];
  const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 16_384) controller.enqueue(bytes.subarray(i, i + 16_384));
    },
    cancel() { cancelled = true; },
  });
  let probes = 0;
  let modelRequests = 0;
  let saves = 0;
  let finishes = 0;
  let latest: ChatMessage[] = [];
  const request: typeof fetch = async (url, init) => {
    if (url === '/api/conversation/chat') { modelRequests++; return new Response(stream); }
    if (url === '/api/collaboration/invoke') {
      assert.deepEqual(JSON.parse(String(init?.body)).input, { sessionId: session.id, runId: 'run-long' });
      probes++;
      if (probes === 1) throw new Error('offline');
      return Response.json({ operationId: session.id, runId: probes === 2 ? 'old-run' : 'run-long',
        status: probes === 3 ? 'running' : probes === 4 ? 'waiting' : 'completed' });
    }
    assert.equal(url, '/api/conversation/sessions/agent-a/session-a');
    return Response.json({ ...session, revision: 3, pendingRuns: [{ runId: 'run-long', truncated: false,
      events: [...events, { type: 'answer', content: '完整答案' }, { type: 'done', status: 'completed' }] }] });
  };
  const turn = runStreamLoop({ session: { ...session, revision: 1 }, allMessages: [userMessage],
    chatMessages: [userMessage], agent, selectedModel: agent.model, abortController: new AbortController(), request,
    setMessages: messages => { latest = messages; }, refreshSessions: () => undefined,
    saveSessionFn: async value => { saves++; return { ...value, revision: 2 }; },
    generateMessageIdFn: () => 'run-long', onFinish: completed => { assert.equal(completed, true); finishes++; },
  });
  await nextTurn();
  assert.equal(latest.at(-1)?.reasoningContent, reasoning);
  for (let i = 1; i <= 5; i++) {
    t.mock.timers.tick(15_000);
    await nextTurn();
    assert.equal(probes, i);
    assert.equal(cancelled, i === 5);
    assert.equal(finishes, i === 5 ? 1 : 0);
  }
  await turn;
  assert.equal(modelRequests, 1);
  assert.equal(saves, 1);
  assert.equal(latest.at(-1)?.content, '完整答案');
  assert.equal(latest.at(-1)?.streamingPhase, undefined);
  assert.equal(latest.at(-1)?.toolSteps?.length, 238);
});

test('immediate events cancel the pending token flush before a new turn finishes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const displayed: ChatMessage[][] = [];
  const request: typeof fetch = async () => new Response([
    { type: 'token', content: '开头' },
    { type: 'notice', message: '进度' },
    { type: 'token', content: '结尾' },
    { type: 'done' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  let finished = false;
  await runStreamLoop({ session, allMessages: [userMessage], chatMessages: [userMessage], agent,
    selectedModel: agent.model, abortController: new AbortController(), request,
    setMessages: messages => { displayed.push(messages); }, saveSessionFn: async value => value,
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-flush',
    onFinish: () => { finished = true; },
  });
  assert.equal(finished, true);
  assert.equal(displayed.at(-1)?.at(-1)?.content, '开头结尾');
  const completed = displayed.length;
  t.mock.timers.tick(100);
  assert.equal(displayed.length, completed);
});

test('manual compaction consumes lifecycle facts without publishing summary chunks as conversation messages', async () => {
  const progress: string[] = [];
  const markerIds: string[] = [];
  const notice = await requestMonsoonCompaction(session, agent.model, new AbortController().signal, {
    request: async () => new Response([
      { type: 'start', compressedCount: 4 },
      { type: 'compact-start', id: 'compact-a', startedAt: 1, updatedAt: 1 },
      { type: 'token', content: '未提交摘要' },
      { type: 'compaction-notice', message: '已切换备用模型' },
      { type: 'compact-done', id: 'compact-a', startedAt: 1, updatedAt: 2 },
      { type: 'done', markerId: 'marker-a' },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')),
    onProgress: event => progress.push(event.type),
    onCommitted: id => markerIds.push(id),
  });
  assert.equal(notice, '已切换备用模型');
  assert.deepEqual(progress, ['compact-start', 'compact-done']);
  assert.deepEqual(markerIds, ['marker-a']);
  assert.equal(hasNewCompactionCheckpoint(session, session), false);
  const committed = { ...session, messages: [...session.messages,
    { ...userMessage, id: 'marker-a', role: 'system' as const, type: 'compact-marker' }] };
  assert.equal(hasNewCompactionCheckpoint(session, committed), true);
  assert.equal(hasNewCompactionCheckpoint(session, committed, 'marker-a'), true);
  assert.equal(hasNewCompactionCheckpoint(session, committed, 'marker-from-another-request'), false);
  assert.equal(hasNewCompactionCheckpoint({ ...session, revision: 4 }, { ...committed, revision: 3 }), false);
  assert.equal(hasNewCompactionCheckpoint(session, { ...committed, agentId: 'other' }), false);
});

test('a manual compaction stream without done never reports success', async () => {
  await assert.rejects(requestMonsoonCompaction(session, agent.model, new AbortController().signal, {
    request: async () => new Response('data: {"type":"token","content":"partial"}\n\n'),
    onProgress: () => {},
  }), /确认结果前中断/);
});

test('image turn sends the original message id and full-image intent outside model messages', async () => {
  const images = ['a', 'b'].map(id => ({ id, name: `${id}.png`, mimeType: 'image/png', size: 1 }));
  const writes: ChatSession[] = [];
  const request: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.sourceMessageId, userMessage.id);
    assert.equal(body.requireAllImages, true);
    assert.equal(Object.hasOwn(body.messages[0], 'sourceMessageId'), false);
    return new Response('data: {"type":"done"}\n\n');
  };
  await runStreamLoop({ session, allMessages: [{ ...userMessage, images }],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model, requireAllImages: true,
    abortController: new AbortController(), request, setMessages: () => undefined,
    saveSessionFn: async value => { writes.push(value); return value; }, refreshSessions: () => undefined,
    generateMessageIdFn: () => 'run-a' });
  assert.equal(writes.at(-1)?.messages.at(-1)?.runCommitted, true);
});

test('automatic compaction checkpoint revision reaches the final reply save', async () => {
  const writes: ChatSession[] = [];
  const marker = { id: 'compact-a', role: 'system', content: '摘要', timestamp: 'now',
    type: 'compact-marker', contextExact: true, nativeContext: [{ role: 'system', content: '摘要' }] };
  const request: typeof fetch = async () => new Response([
    { type: 'context-compacted', revision: 9, marker },
    { type: 'token', content: '回复' }, { type: 'done' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  await runStreamLoop({ session: { ...session, revision: 7 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: () => undefined,
    saveSessionFn: async value => { writes.push(structuredClone(value));
      return { ...value, revision: (value.revision ?? 0) + 1 }; },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a',
  });
  assert.deepEqual(writes.map(write => write.revision), [7, 9]);
  assert.deepEqual(writes[1]?.messages.map(message => message.id), ['user-a', 'compact-a', 'run-a']);
});

test('a repeated old compaction cannot lower the final save revision or reorder the latest context', async () => {
  const writes: ChatSession[] = [];
  const marker = (id: string, content: string) => ({ id, role: 'system', content, timestamp: 'now',
    type: 'compact-marker', contextExact: true, nativeContext: [{ role: 'system', content }] });
  const first = marker('compact-first', '旧交接');
  const request: typeof fetch = async () => new Response([
    { type: 'context-compacted', revision: 9, marker: first },
    { type: 'context-compacted', revision: 10, marker: marker('compact-second', '新交接') },
    { type: 'context-compacted', revision: 9, marker: first },
    { type: 'token', content: '继续完成' }, { type: 'done' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  await runStreamLoop({ session: { ...session, revision: 7 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: () => undefined,
    saveSessionFn: async value => { writes.push(structuredClone(value));
      return { ...value, revision: (value.revision ?? 0) + 1 }; },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a' });
  assert.equal(writes.at(-1)?.revision, 10);
  assert.deepEqual(writes.at(-1)?.messages.map(message => message.id), ['user-a', 'compact-first', 'compact-second', 'run-a']);
});

test('a failed initial save neither starts nor probes a model run', async () => {
  let requests = 0;
  let saves = 0;
  let completed: boolean | undefined;
  const rendered: ChatMessage[][] = [];
  const request = async () => { requests++; throw new Error('request must not run'); };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = request;
  try {
    await runStreamLoop({
      session, allMessages: [userMessage], chatMessages: [{ role: 'user', content: '开始' }],
      agent, selectedModel: agent.model, abortController: new AbortController(), request,
      setMessages: messages => rendered.push(messages),
      saveSessionFn: async value => { if (++saves === 1) throw new Error('disk full'); return value; },
      refreshSessions: () => undefined,
      generateMessageIdFn: () => 'run-a',
      onFinish: value => { completed = value; },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests, 0);
  assert.equal(saves, 1);
  assert.equal(completed, false);
  assert.match(rendered.at(-1)?.at(-1)?.content ?? '', /disk full/);
});

test('final stream save uses the revision returned by its own initial save', async () => {
  const writes: ChatSession[] = [];
  const request: typeof fetch = async () => new Response('data: {"type":"done"}\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  await runStreamLoop({
    session: { ...session, revision: 7 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: () => undefined,
    saveSessionFn: async value => {
      writes.push(structuredClone(value));
      return { ...value, revision: (value.revision ?? 0) + 1 };
    },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a',
  });

  assert.equal(writes.length, 2);
  assert.deepEqual(writes.map(write => write.revision), [7, 8]);
  assert.deepEqual(writes[1]?.messages.map(message => message.id), ['user-a', 'run-a']);
  assert.equal(writes[0]?.messages.at(-1)?.runCommitted, false);
  assert.equal(writes[1]?.messages.at(-1)?.runCommitted, true);
});

test('a disconnected stream keeps its journal recoverable after saving visible partial output', async () => {
  const writes: ChatSession[] = [];
  const request: typeof fetch = async (_input, init) => init?.body
    && JSON.parse(String(init.body)).sessionId
    ? new Response('data: {"type":"token","content":"partial"}\n\n')
    : new Response('', { status: 404 });
  await runStreamLoop({
    session: { ...session, revision: 2 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: () => undefined,
    saveSessionFn: async value => {
      writes.push(structuredClone(value));
      return { ...value, revision: (value.revision ?? 0) + 1 };
    },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a',
  });
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.messages.at(-1)?.runCommitted, false);
});

test('a lost final event preserves the delivered answer even when there were no answer tokens', async () => {
  const writes: ChatSession[] = [];
  let finished = 0;
  const request: typeof fetch = async url => url === '/api/conversation/chat'
    ? new Response('data: {"type":"answer","content":"完整回复"}\n\n')
    : Response.json({ operationId: session.id, runId: 'run-a', status: 'running' });
  await runStreamLoop({ session, allMessages: [userMessage], chatMessages: [userMessage],
    agent, selectedModel: agent.model, abortController: new AbortController(), request,
    saveSessionFn: async value => { writes.push(value); return value; }, generateMessageIdFn: () => 'run-a',
    setMessages: () => undefined, refreshSessions: () => undefined,
    onFinish: completed => { assert.equal(completed, false); finished++; },
  });
  assert.equal(finished, 1);
  const saved = writes.at(-1)?.messages.at(-1);
  assert.match(saved?.content ?? '', /^完整回复[\s\S]+连接中断/);
  assert.equal(saved?.runCommitted, false);
});

test('a disconnected stream reads the completed reply and latest history without repeating the turn', async () => {
  const writes: ChatSession[] = [];
  const rendered: ChatMessage[][] = [];
  const paths: string[] = [];
  const newerHuman = { ...userMessage, id: 'newer-user', content: '由别处补充' };
  const done = { type: 'done', status: 'completed' };
  const nativeContext = [{ role: 'assistant', content: '已完整交付' }];
  let completed: boolean | undefined;
  const request: typeof fetch = async (input, init) => {
    const url = String(input);
    paths.push(url);
    if (url === '/api/conversation/chat') {
      return new Response('data: {"type":"token","content":"partial"}\n\n');
    }
    if (url === '/api/collaboration/invoke') {
      assert.equal(JSON.parse(String(init?.body)).method, 'getRun');
      return Response.json({ operationId: session.id, runId: 'run-a', status: 'completed' });
    }
    assert.equal(url, '/api/conversation/sessions/agent-a/session-a');
    assert.equal(init?.method ?? 'GET', 'GET');
    return Response.json({ ...session, revision: 5, messages: [...writes[0].messages, newerHuman],
      pendingRuns: [{ runId: 'run-a', truncated: false, events: [
        { type: 'answer', content: '已完整交付', nativeContext }, done,
      ] }] });
  };
  await runStreamLoop({ session: { ...session, revision: 2 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: messages => rendered.push(messages),
    saveSessionFn: async value => { writes.push(structuredClone(value)); return { ...value, revision: 3 }; },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a',
    onFinish: value => { completed = value; },
  });
  assert.deepEqual(paths, ['/api/conversation/chat', '/api/collaboration/invoke', '/api/conversation/sessions/agent-a/session-a']);
  assert.equal(writes.length, 1);
  assert.deepEqual(rendered.at(-1)?.map(message => message.content), ['开始', '已完整交付', '由别处补充']);
  assert.deepEqual(rendered.at(-1)?.[1]?.nativeContext, nativeContext);
  assert.equal(completed, true);
});

test('an authoritative aborted terminal clears the live phase and preserves an empty stopped turn', async () => {
  const writes: ChatSession[] = [];
  const rendered: ChatMessage[][] = [];
  const request: typeof fetch = async () => new Response('data: {"type":"done","status":"aborted"}\n\n');
  await runStreamLoop({ session: { ...session, revision: 2 }, allMessages: [userMessage],
    chatMessages: [{ role: 'user', content: '开始' }], agent, selectedModel: agent.model,
    abortController: new AbortController(), request, setMessages: messages => rendered.push(messages),
    saveSessionFn: async value => { writes.push(structuredClone(value)); return { ...value, revision: 3 }; },
    refreshSessions: () => undefined, generateMessageIdFn: () => 'run-a',
  });
  const local = rendered.at(-1)?.at(-1);
  const saved = writes.at(-1)?.messages.at(-1);
  assert.equal(local?.streamStopped, true);
  assert.equal(local?.streamingPhase, undefined);
  assert.equal(local?.content, '');
  assert.equal(saved?.streamStopped, true);
  assert.notEqual(saved?.runCommitted, true);
});

test('intermediate usage refreshes immediately while missing reports remain unknown facts', async () => {
  const order: string[] = [];
  const request: typeof fetch = async () => new Response([
    { type: 'usage', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } },
    { type: 'usage', usage: null },
    { type: 'done' },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });
  let saves = 0;
  await runStreamLoop({
    session: { ...session, tokenUsage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } },
    allMessages: [userMessage], chatMessages: [{ role: 'user', content: '开始' }],
    agent, selectedModel: agent.model, abortController: new AbortController(), request,
    setMessages: () => undefined,
    saveSessionFn: async value => {
      order.push(`save:${++saves}:${value.tokenUsage?.totalTokens ?? 'unknown'}`);
      return { ...value, revision: saves };
    },
    refreshSessions: () => { order.push('refresh'); },
    generateMessageIdFn: () => 'run-a',
  });
  assert.deepEqual(order, ['save:1:2', 'refresh', 'refresh', 'refresh', 'save:2:unknown', 'refresh']);
});
