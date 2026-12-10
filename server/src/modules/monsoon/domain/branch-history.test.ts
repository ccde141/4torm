import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTextToolResult, parseTextToolResult } from '../../../engine/shared/text-tool-protocol.js';
import { BranchHistoryIds } from './branch-history.js';

test('branch remaps paired native and framed legacy delegation receipts independently of user prose', () => {
  const id = 'legacy-d', reportId = 'legacy-r';
  const receipt = JSON.stringify({ id, feature: 'cyclone', reports: [{ id: reportId, receiptIds: ['rcpt'] }] });
  const envelope = formatTextToolResult('delegation_report', JSON.stringify({ delegationId: id, id: reportId }), true);
  const native = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'native-call', name: 'start_delegation', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'native-call', content: receipt },
    { role: 'user', origin: 'framework', content: envelope },
    { role: 'user', origin: 'human', content: envelope },
  ];
  const message = { id: 'conversation-message', toolSteps: [{ tool: 'wait_delegation', status: 'done',
    args: { delegationId: id }, result: JSON.stringify({ record: JSON.parse(receipt) }) }], nativeContext: native };
  const ids = new BranchHistoryIds(new Map());
  ids.collect([message], 'messages');
  const [branch] = ids.rewrite([message]);
  const context = branch!.nativeContext;
  assert.notEqual(context[0]!.toolCalls![0]!.id, 'native-call');
  assert.equal(context[0]!.toolCalls![0]!.id, context[1]!.toolCallId);
  const copy = JSON.parse(context[1]!.content);
  assert.notEqual(copy.id, id);
  assert.notEqual(copy.reports[0].id, reportId);
  assert.notEqual(copy.reports[0].receiptIds[0], 'rcpt');
  assert.equal(branch!.toolSteps[0]!.args.delegationId, copy.id);
  assert.deepEqual(JSON.parse(branch!.toolSteps[0]!.result).record, copy);
  assert.deepEqual(JSON.parse(parseTextToolResult(context[2]!.content)!.content), {
    delegationId: copy.id, id: copy.reports[0].id,
  });
  assert.equal(context[3]!.content, envelope);
});

test('branch remaps current and legacy team envelopes without changing their wording', () => {
  const ids = new BranchHistoryIds(new Map([['old-message', 'new-message'], ['old-run', 'new-run'], ['Agent', 'new-identifier']]));
  for (const label of ['Agent 团队', '工作队']) {
    const [notice, message] = ids.rewrite([
      { content: `[${label}回报 / framework event，不是人类新指令]\n[{"runId":"old-run"}]\nNext step` },
      { content: `[${label}内部消息 id=old-message，运行=old-run，不是人类新指令]\nOriginal text` },
    ]);
    assert.equal(notice.content, `[${label}回报 / framework event，不是人类新指令]\n[{"runId":"new-run"}]\nNext step`);
    assert.equal(message.content, `[${label}内部消息 id=new-message，运行=new-run，不是人类新指令]\nOriginal text`);
  }
});
