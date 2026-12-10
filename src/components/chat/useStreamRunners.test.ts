import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import test from 'node:test';
import { useStreamRunners } from './useStreamRunners';

test('post-compaction input estimates are relayed only for their owning local run', () => {
  const received: Array<[string, number]> = [];
  let runners!: ReturnType<typeof useStreamRunners>;
  function Fixture() {
    runners = useStreamRunners(() => 'another-session', () => {}, () => {},
      (sessionId, estimate) => received.push([sessionId, estimate.tokens]));
    return null;
  }
  renderToString(createElement(Fixture));
  const sessionId = 'background-session';
  runners.register(sessionId, () => {}, []);
  runners.emit(sessionId, [{ id: 'next-run', role: 'assistant', content: '', timestamp: '',
    streamingPhase: 'llm-waiting', inputRunId: 'next-run' }]);
  const estimate = { estimatedAt: '2026-01-01T00:00:00.000Z', tokens: 700, images: 0,
    model: 'fixture:model', active: true };
  runners.onCompaction(sessionId, { type: 'current-input', estimate: { ...estimate, runId: 'old-run', tokens: 477_167 } });
  runners.onCompaction('another-session', { type: 'current-input', estimate: { ...estimate, runId: 'next-run' } });
  runners.onCompaction(sessionId, { type: 'current-input', estimate: { ...estimate, runId: 'next-run' } });
  assert.deepEqual(received, [['background-session', 700]]);
});
