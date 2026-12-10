import assert from 'node:assert/strict';
import test from 'node:test';
import { appendMeetingReasoning, createChairAssistantMessage } from './meeting-reasoning.js';

test('会议思考流独立累积，不修改可见正文', () => {
  const message = { content: '正文', reasoning: '第一段' };
  appendMeetingReasoning(message, '第二段');
  assert.deepEqual(message, { content: '正文', reasoning: '第一段第二段' });
});

test('会长回复快照保留正文、模型思考和签名的历史归属', () => {
  const reply = {
    content: '最终回复', reasoningContent: '模型思考',
    reasoningEnvelope: { field: 'anthropic_thinking' as const,
      value: [{ type: 'thinking', thinking: '模型思考', signature: 'fixture-signature' }] },
    modelHistoryState: { providerId: 'fixture', model: 'chair', revision: 'config', chainId: 'chain' },
  };
  assert.deepEqual(createChairAssistantMessage(reply), {
    role: 'assistant',
    ...reply,
  });
});
