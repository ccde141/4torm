import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { CollaborationProbeItem } from '../../../api/collaboration';
import { ClientFrameworkError } from '../../../api/error-contract';
import {
  composerDraftKey, createComposerDraftStore, draftSendOutcome, terminalDraftExecution,
  useDiscardFinishedComposerDrafts, type ComposerDraft,
} from './composer-drafts';

const nodeDraft: ComposerDraft = { workflowId: 'workflow', executionId: 'run', nodeId: 'agent', surface: 'node', text: '  draft\n' };
const key = ({ workflowId, executionId, nodeId, surface }: ComposerDraft) =>
  composerDraftKey(workflowId, executionId, nodeId, surface);

test('drafts preserve exact text separately by workflow, execution, node and meeting surface', () => {
  const store = createComposerDraftStore();
  const publicDraft = { ...nodeDraft, nodeId: 'meeting', surface: 'public', text: 'open the next round' } as const;
  const chairDraft = { ...publicDraft, surface: 'chair', text: 'what are the risks?' } as const;
  const nextRun = { ...nodeDraft, executionId: 'next', text: 'new round' };
  const otherWorkflow = { ...nodeDraft, workflowId: 'other', text: 'other workflow' };
  for (const draft of [nodeDraft, publicDraft, chairDraft, nextRun, otherWorkflow]) store.write(draft);

  assert.equal(store.read(key(nodeDraft))?.text, '  draft\n');
  assert.equal(store.read(key(publicDraft))?.text, 'open the next round');
  assert.equal(store.read(key(chairDraft))?.text, 'what are the risks?');
  assert.equal(store.read(key(nextRun))?.text, 'new round');
  assert.equal(store.read(key(otherWorkflow))?.text, 'other workflow');
  assert.equal(store.hasDraft('workflow', 'run', 'meeting'), true);
  assert.equal(store.hasDraft('workflow', 'next', 'meeting'), false);
});

test('a late send receipt cannot clear text edited after the request, including the same text retyped', () => {
  const store = createComposerDraftStore();
  store.write(nodeDraft);
  const sent = store.read(key(nodeDraft));
  assert.equal(store.beginSend(sent), true);
  assert.equal(store.beginSend(sent), false);
  assert.equal(store.hasDraft('workflow'), false);
  store.write({ ...nodeDraft, text: 'new words' });
  store.write({ ...nodeDraft });
  assert.equal(store.beginSend(store.read(key(nodeDraft))), false, 'a reopened composer cannot start a second send');
  store.finishSend(sent, 'accepted');
  assert.equal(store.read(key(nodeDraft))?.text, nodeDraft.text);
  const retry = store.read(key(nodeDraft));
  store.beginSend(retry);
  store.finishSend(retry, 'accepted');
  assert.equal(store.hasDraft('workflow'), false);
});

test('a rejected send restores only its pending text and cannot resurrect a finished run', () => {
  const store = createComposerDraftStore();
  store.write(nodeDraft);
  const sent = store.read(key(nodeDraft));
  store.beginSend(sent);
  store.finishSend(sent, 'rejected');
  assert.equal(store.read(key(nodeDraft))?.text, nodeDraft.text);
  const retry = store.read(key(nodeDraft));
  store.beginSend(retry);
  store.clearExecution(nodeDraft);
  store.finishSend(retry, 'rejected');
  assert.equal(store.read(key(nodeDraft)), undefined);
});

test('clearing newer edits during a pending send does not resurrect the earlier draft on failure', () => {
  const store = createComposerDraftStore();
  store.write(nodeDraft);
  const sent = store.read(key(nodeDraft));
  assert.equal(store.beginSend(sent), true);
  store.write({ ...nodeDraft, text: 'new words' });
  store.write({ ...nodeDraft, text: '' });
  store.finishSend(sent, 'rejected');
  assert.equal(store.read(key(nodeDraft)), undefined);
});

test('resolving a lost receipt restores the exact draft with a scoped uncertainty notice', () => {
  const store = createComposerDraftStore();
  store.write(nodeDraft);
  const sent = store.read(key(nodeDraft));
  store.beginSend(sent);
  assert.equal(store.sendState(key(nodeDraft)), 'sending');
  store.finishSend(sent, 'unknown');
  assert.equal(store.read(key(nodeDraft))?.text, nodeDraft.text);
  assert.equal(store.sendState(key(nodeDraft)), 'unknown');
  assert.equal(store.sendState(key({ ...nodeDraft, surface: 'chair' })), undefined);
  const retry = store.read(key(nodeDraft));
  assert.equal(store.beginSend(retry), true);
  store.finishSend(sent, 'accepted');
  assert.equal(store.sendState(key(nodeDraft)), 'sending', 'a late receipt for the first attempt cannot settle a retry');
  store.finishSend(retry, 'accepted');
  assert.equal(store.sendState(key(nodeDraft)), undefined);
});

test('a stopped public round confirms delivery while ambiguous transport and model errors do not', () => {
  const frameworkError = (code: string) => new ClientFrameworkError({ code, message: code });
  assert.equal(draftSendOutcome('public', frameworkError('TRADEWIND_MEETING_ROUND_CANCELLED')), 'accepted');
  assert.equal(draftSendOutcome('public', frameworkError('TRADEWIND_MEETING_ROUND_ACTIVE')), 'rejected');
  assert.equal(draftSendOutcome('chair', frameworkError('AGENT_NOT_FOUND')), 'unknown');
  assert.equal(draftSendOutcome('node', frameworkError('TRADEWIND_NODE_BUSY')), 'rejected');
  assert.equal(draftSendOutcome('node', new TypeError('Failed to fetch')), 'unknown');
});

test('only a confirmed whole-run terminal fact clears drafts for that exact execution', () => {
  const store = createComposerDraftStore();
  const chairDraft = { ...nodeDraft, nodeId: 'meeting', surface: 'chair' } as const;
  const nextRun = { ...nodeDraft, executionId: 'later-run' };
  for (const draft of [nodeDraft, chairDraft, nextRun]) store.write(draft);
  const fact: CollaborationProbeItem = { operationId: 'workflow', runId: 'run', title: 'Workflow', status: 'completed' };
  assert.equal(terminalDraftExecution({ ...fact, runId: undefined }), undefined);
  assert.equal(terminalDraftExecution({ ...fact, parentOperationId: 'workflow' }), undefined);
  assert.equal(terminalDraftExecution({ ...fact, status: 'waiting', phase: 'checkpoint-recovery' }), undefined);
  for (const status of ['completed', 'aborted', 'failed', 'crashed'] as const) {
    assert.deepEqual(terminalDraftExecution({ ...fact, status }), { workflowId: 'workflow', executionId: 'run' });
  }
  const finished = terminalDraftExecution(fact);
  assert.ok(finished);
  store.clearExecution(finished);
  assert.equal(store.hasDraft('workflow', 'run'), false);
  assert.equal(store.hasDraft('workflow', 'later-run'), true);
});

test('a late archive check cannot discard a draft once the same run awaits recovery', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost', pretendToBeVisual: true });
  const env = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [name, value] of Object.entries(env)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name));
  }
  const pending = Promise.withResolvers<Response>();
  const inspect = t.mock.method(globalThis, 'fetch', (url: string, options?: RequestInit) => {
    assert.equal(url, '/api/collaboration/operation');
    assert.deepEqual(JSON.parse(String(options?.body)), { feature: 'tradewind', operationId: 'workflow', runId: 'run' });
    return pending.promise;
  });
  const store = createComposerDraftStore();
  const run = { operationId: 'workflow', runId: 'run', title: 'Workflow' };
  store.write(nodeDraft);
  function Fixture({ probes }: { probes: CollaborationProbeItem[] }) {
    useDiscardFinishedComposerDrafts(store, probes);
    return null;
  }
  const root = createRoot(dom.window.document.querySelector('main')!);
  const publish = (probes: CollaborationProbeItem[]) => act(async () => root.render(createElement(Fixture, { probes })));
  try {
    await publish([]);
    assert.equal(inspect.mock.callCount(), 1);
    await publish([{ ...run, status: 'waiting', phase: 'checkpoint-recovery' }]);
    await act(async () => pending.resolve(Response.json({ ...run, status: 'crashed' })));
    assert.equal(store.read(key(nodeDraft))?.text, nodeDraft.text);
    await publish([{ ...run, status: 'completed' }]);
    assert.equal(store.read(key(nodeDraft)), undefined);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
  }
});
