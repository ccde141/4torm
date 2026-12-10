import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConvectionSessionData } from '../infrastructure/session-store.js';
import { applyChairReply } from './chair-round.js';
import { buildConvectionChairContext } from './chair-context.js';

function session(): ConvectionSessionData {
  return {
    id: 'meeting', title: '会议', topic: '测试', chairAgentId: 'chair',
    participantAgentIds: [], publicMessages: [], chairMessages: [],
    createdAt: '', updatedAt: '',
  };
}

test('空正文仍先保存并推送提供商实际用量，然后报告协议错误', async () => {
  const target = session();
  const snapshots: ConvectionSessionData[] = [];
  const events: Array<{ type: string; usage?: { promptTokens: number } }> = [];
  const usage = { promptTokens: 680, completionTokens: 0, totalTokens: 680 };
  await assert.rejects(
    applyChairReply(target, { content: '', usage },
      async () => { snapshots.push(structuredClone(target)); },
      event => events.push(event)),
    error => (error as { data?: { code?: string } }).data?.code === 'MODEL_EMPTY_RESPONSE',
  );
  assert.equal(snapshots[0].chairTokenUsage?.promptTokens, 680);
  assert.equal(target.chairMessages.length, 0);
  assert.deepEqual(events, [{ type: 'usage', usage }]);
});

test('正常正文仍与用量一起落盘并发完成事件', async () => {
  const target = session();
  target.chairActiveContext = [];
  const system = { role: 'system' as const, content: '静态职责' };
  const events: string[] = [];
  const usage = { promptTokens: 700, completionTokens: 20, totalTokens: 720 };
  const reply = {
    content: '答复', reasoningContent: '分析',
    reasoningEnvelope: { field: 'reasoning_details' as const,
      value: [{ type: 'reasoning.encrypted', data: 'fixture-details' }] },
    modelHistoryState: { providerId: 'fixture', model: 'chair', revision: 'config', chainId: 'chain' },
  };
  await applyChairReply(target, { ...reply, usage }, async () => {
    assert.equal(target.chairTokenUsage?.promptTokens, 700);
    assert.deepEqual(target.chairMessages.at(-1), { role: 'assistant', ...reply, runId: 'run-a' });
  }, event => { events.push(event.type); }, 'run-a', [system]);
  assert.deepEqual(buildConvectionChairContext(target, system).at(-1), { role: 'assistant', ...reply });
  assert.deepEqual(events, ['usage', 'chair-done']);
});
