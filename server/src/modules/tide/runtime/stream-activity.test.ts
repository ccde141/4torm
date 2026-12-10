import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTideStreamActivity } from './stream-activity.js';

test('Tide tracks provider send, reasoning, preparation and execution from distinct events', () => {
  const waiting = projectTideStreamActivity(undefined, { type: 'model-request', request: {
    id: 'request-a', purpose: 'conversation', state: 'sent', startedAt: new Date(1_000).toISOString(),
    updatedAt: new Date(2_000).toISOString(), estimatedInputTokens: 500, imageCount: 0, usageComplete: false,
  } }, 3_000);
  assert.deepEqual(waiting, { phase: 'waiting', startedAt: 2_000 });
  const reasoning = projectTideStreamActivity(waiting, { type: 'reasoning', content: 'Draft' }, 4_000);
  assert.deepEqual(reasoning, { phase: 'reasoning', startedAt: 4_000 });
  assert.equal(projectTideStreamActivity(reasoning, { type: 'reasoning', content: ' continued' }, 4_500), reasoning);
  const preparing = projectTideStreamActivity(reasoning, { type: 'tool-progress', stage: 'preparing',
    tool: 'read_file', argumentChars: 9, elapsed: 1_000 }, 5_000);
  assert.deepEqual(projectTideStreamActivity(preparing, { type: 'tool-progress', stage: 'preparing',
    tool: 'read_file', argumentChars: 18, elapsed: 1_500 }, 5_500),
  { phase: 'tool-preparing', tool: 'read_file', argumentChars: 18, startedAt: 5_000 });
  const executing = projectTideStreamActivity(preparing, { type: 'tool-call', tool: 'read_file',
    args: { path: 'report.md', unrelated: 'private input' } }, 6_000);
  assert.deepEqual(executing, { phase: 'tool-exec', tool: 'read_file', startedAt: 6_000, targetInput: { path: 'report.md' } });
  assert.equal(projectTideStreamActivity(executing, { type: 'tool-result', tool: 'read_file', result: 'ok', ok: true }, 7_000), undefined);
  const streaming = projectTideStreamActivity(undefined, { type: 'token', content: 'Reply' }, 8_000);
  assert.deepEqual(streaming, { phase: 'streaming', startedAt: 8_000 });
  assert.equal(projectTideStreamActivity(streaming, { type: 'done' }, 9_000), undefined);
});
