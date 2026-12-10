import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n/LocaleContext';
import type { Agent } from '../../types';
import type { ChatSession } from '../../store/chat';
import { applyModelRequest } from '../../lib/model-usage';

registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { MonsoonSidebar } = await import('./MonsoonSidebar');
const agent = { id: 'agent-fixture', name: 'Fixture', status: 'idle' } as Agent;
const base: ChatSession = { id: 'session-fixture', agentId: agent.id, agentName: 'Fixture', title: 'Fixture',
  model: 'fixture:model', systemPrompt: '', messages: [], createdAt: '', updatedAt: '' };
const noop = () => {};
function render(session: ChatSession, running = false) {
  return renderToStaticMarkup(createElement(LocaleProvider, null, createElement(MonsoonSidebar, {
    agents: [agent], selectedAgent: agent, sessions: [session], isRunning: () => running,
    agentIndicators: new Map(), sessionIndicators: new Map(),
    activeSessionId: session.id, selectAgent: noop, selectSession: noop, newSession: noop,
    deleteSession: noop, branchSession: noop, setSessionTier: noop,
  })));
}

test('only a fresh empty session has no input preview; compaction-only metering cannot hide a current estimate', () => {
  assert.match(render(base), /class="session-item__tokens"[^>]*>--<\/span>/);
  const modelUsage = applyModelRequest(undefined, { id: 'summary', purpose: 'compaction', state: 'completed',
    estimatedInputTokens: 2000, imageCount: 0, usageComplete: false,
    startedAt: '2026-10-24T00:00:00Z', updatedAt: '2026-10-24T00:00:01Z' });
  const currentInput = { tokens: 384, images: 0, model: base.model, estimatedAt: '2026-10-24T00:00:02Z' };
  assert.match(render({ ...base, modelUsage, currentInput }), /class="session-item__tokens"[^>]*>384<\/span>/);
});

test('a smaller current context replaces a larger historical measurement in the real sidebar', () => {
  const session = { ...base, tokenUsage: { promptTokens: 9000, completionTokens: 1000, totalTokens: 10000 },
    currentInput: { tokens: 12000, images: 0, model: base.model, estimatedAt: '2026-10-24T00:00:02Z' } };
  assert.match(render(session), />12\.0K<\/span>/);
  assert.match(render({ ...session, currentInput: { ...session.currentInput, tokens: 80 } }), />80<\/span>/);
});

const historical = applyModelRequest(undefined, { id: 'prior-conversation', purpose: 'conversation', state: 'completed',
  estimatedInputTokens: 477167, imageCount: 0, usageComplete: true,
  usage: { promptTokens: 477167, completionTokens: 100, totalTokens: 477267 },
  startedAt: '2026-10-24T00:00:03Z', updatedAt: '2026-10-24T00:00:04Z' });
const freshEstimate = { tokens: 400, images: 0, model: base.model, contextRevision: 2,
  estimatedAt: '2026-10-24T00:00:02Z' };

test('a later historical measurement cannot displace a current idle estimate', () => {
  const html = render({ ...base, messageRevision: 2, currentInput: freshEstimate, modelUsage: historical });
  assert.match(html, /class="session-item__tokens"[^>]*>400<\/span>/);
});

test('a historical badge is visibly marked when a current estimate is unavailable or stale', () => {
  const html = render({ ...base, messageRevision: 3, currentInput: freshEstimate, modelUsage: historical });
  assert.match(html, /class="session-item__tokens"[^>]*>上次 477\.2K<\/span>/);
  assert.match(render({ ...base, tokenUsage: historical.latest?.usage }), />上次 477\.2K<\/span>/);
});

test('newer prefill telemetry supersedes an idle preview only while a request is actually running', () => {
  const modelUsage = applyModelRequest(historical, { ...historical.latest!, id: 'new-conversation', state: 'sent',
    startedAt: '2026-10-24T00:00:05Z', updatedAt: '2026-10-24T00:00:05Z',
    estimatedInputTokens: 2000, wasSent: true, usage: undefined, usageComplete: false });
  const session = { ...base, messageRevision: 2, currentInput: freshEstimate, modelUsage };
  assert.match(render(session), />400<\/span>/);
  assert.match(render(session, true), /本轮模型请求[^>]*>2\.0K<\/span>/);
  assert.match(render({ ...session, currentInput: { ...freshEstimate, active: true, tokens: 500 } }, true), />500<\/span>/);
  assert.match(render({ ...session, currentInput: { ...freshEstimate, estimatedAt: '2026-10-24T00:00:06Z' } }, true), />400<\/span>/);
});
