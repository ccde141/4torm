import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkflowRunEvent } from './records-client';
import { envelopeTextPreview, presentRunEvent, runDuration } from './record-copy';

const nodes = [{ id: 'review', label: '交付核对' }, { id: 'make', label: '资料整理' }, { id: 'handoff', label: '同名节点' }];
const event = (overrides: Partial<WorkflowRunEvent>): WorkflowRunEvent => ({
  eventTypeId: 'node-error', nodeId: 'review', timestamp: '2026-11-26T10:57:14Z',
  eventOffset: 0, preview: '', hasPayload: true, ...overrides,
});

test('archive duration uses recorded start and end times', () => {
  const startTime = '2026-11-26T10:57:14.000Z';
  assert.equal(runDuration({ startTime, endTime: '2026-11-26T10:58:46.000Z' }, false), '1 分 32 秒');
  assert.equal(runDuration({ startTime, endTime: '2026-11-26T12:02:15.000Z' }, true), '1h 5m 1s');
  assert.equal(runDuration({ startTime }, false), undefined);
  assert.equal(runDuration({ startTime, endTime: '2026-11-26T09:55:14.000Z' }, false), undefined);
  assert.equal(runDuration({ startTime, endTime: 'invalid' }, false), undefined);
});

test('handoff rows use archived node names and recorded delivery status', () => {
  const received = presentRunEvent(event({
    eventTypeId: 'handoff-received', source: 'make', target: 'review', preview: '{"incomplete":',
  }), nodes, false);
  assert.equal(received.title, '已接收');
  assert.equal(received.route, '资料整理 → 交付核对');
  assert.equal(received.message, undefined);
  assert.equal(presentRunEvent(event({
    eventTypeId: 'handoff-received', preview: '{"source":"make","target":"review"}',
  }), nodes, false).route, '资料整理 → 交付核对');

  const sent = presentRunEvent(event({ eventTypeId: 'handoff-sent', target: 'make' }), nodes, true);
  assert.equal(sent.title, 'Sent');
  assert.equal(sent.route, '交付核对 → 资料整理');

  const legacy = presentRunEvent(event({ eventTypeId: 'handoff', preview: '{"target":"handoff"}' }), nodes, false);
  assert.equal(legacy.title, '交接记录');
  assert.equal(legacy.node, '交付核对');
  assert.equal(legacy.route, undefined);
});

test('event rows prefer projected human-readable messages and keep unknown codes out of the title', () => {
  const error = presentRunEvent(event({ message: '缺少必需配置\n技术细节', preview: '{"unrelated":' }), nodes, false);
  assert.equal(error.message, '缺少必需配置');
  assert.equal(error.tone, 'error');
  assert.equal(presentRunEvent(event({ preview: '{"message":"旧记录里的说明"}' }), nodes, false).message, '旧记录里的说明');
  assert.equal(presentRunEvent(event({ preview: '历史备注' }), nodes, false).message, '历史备注');

  for (const eventTypeId of ['internal-technical-event', '__proto__', 'constructor']) {
    const other = presentRunEvent(event({ eventTypeId, nodeId: 'missing', preview: '{"unrelated":' }), nodes, true);
    assert.equal(other.title, 'Other event');
    assert.equal(other.node, undefined);
    assert.equal(other.message, undefined);
  }
});

test('envelope previews stay short and skip fenced code without changing the original', () => {
  const code = '```pwsh\nGet-Date\n```';
  assert.equal(envelopeTextPreview(code), undefined);
  assert.equal(envelopeTextPreview(`${code}\n\n## 核对简报\n下面是资料`), '核对简报');
  assert.equal(envelopeTextPreview('~~~js\nconst a = 1\n~~~\n收到。'), '收到。');
  assert.equal(envelopeTextPreview('    indented code\n已核对。'), '已核对。');
  assert.equal(envelopeTextPreview('🌊'.repeat(141)), `${'🌊'.repeat(139)}…`);
});
