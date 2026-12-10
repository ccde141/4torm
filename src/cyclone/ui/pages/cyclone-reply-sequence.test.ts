import assert from 'node:assert/strict';
import test from 'node:test';
import type { DisplayBlock, DisplayMessage } from './messageDisplay.js';
import { applySeatEvent, emptyLive } from './seat-stream-events.js';
import { contextToDisplay } from './messageDisplay.js';
import { seatHistoryBeforeLive } from './seat-live-history.js';
import {
  appendReplyBlock,
  appendReplyText,
  buildSeatDisplayHistory,
  reconcileReplyAnswer,
  type CycloneReplySegment,
} from './cyclone-reply-sequence.js';

function tool(tool: string): DisplayBlock {
  return { kind: 'tool', tool, args: {}, status: 'success' };
}

function describe(segments: CycloneReplySegment[]) {
  return segments.flatMap(segment => [
    ...(segment.content ? [`text:${segment.content}`] : []),
    ...segment.blocks.map(block => `block:${block.kind === 'tool' ? block.tool : block.kind}`),
  ]);
}

test('复杂穿插按正文与工具的真实边界形成展示序列', () => {
  const segments: CycloneReplySegment[] = [];
  appendReplyText(segments, '第一波');
  appendReplyBlock(segments, tool('read_file'));
  appendReplyBlock(segments, tool('write_file'));
  appendReplyText(segments, '第二波');
  appendReplyBlock(segments, { kind: 'delegate', id: 'd1', task: 'test', steps: [], status: 'success' });
  appendReplyBlock(segments, { kind: 'contact', id: 'c1', target: '信息搜集者', message: 'test', status: 'success' });
  appendReplyText(segments, '第三波');
  appendReplyBlock(segments, tool('dispatch'));
  appendReplyText(segments, '最后一波');
  appendReplyBlock(segments, { kind: 'ask', question: '继续吗？', answered: false });

  assert.deepEqual(describe(segments), [
    'text:第一波', 'block:read_file', 'block:write_file',
    'text:第二波', 'block:delegate', 'block:contact',
    'text:第三波', 'block:dispatch',
    'text:最后一波', 'block:ask',
  ]);
});

test('最终 answer 只补充尚未流式出现的尾段', () => {
  const segments: CycloneReplySegment[] = [];
  appendReplyText(segments, '第一波');
  appendReplyBlock(segments, tool('read_file'));
  appendReplyText(segments, '第二波');

  reconcileReplyAnswer(segments, '第一波\n\n第二波\n\n最终总结');

  assert.deepEqual(describe(segments), [
    'text:第一波', 'block:read_file', 'text:第二波', 'text:最终总结',
  ]);
});

test('模型终态失败在已完成的工具后保留错误正文，不冒充最终 answer', () => {
  const live = emptyLive();
  applySeatEvent({ type: 'token', content: '先保存岗位资料。' }, live);
  applySeatEvent({ type: 'tool-call', tool: 'seat_memory_write', args: {} }, live);
  applySeatEvent({ type: 'tool-result', tool: 'seat_memory_write', result: 'saved', ok: true }, live);
  applySeatEvent({ type: 'error', message: 'request budget reached' }, live);
  assert.deepEqual(describe(live.segments), [
    'text:先保存岗位资料。', 'block:seat_memory_write', 'text:\n[错误] request budget reached',
  ]);
  assert.equal(live.phase, '');
  assert.deepEqual(live.segments[0].blocks[0], {
    kind: 'tool', tool: 'seat_memory_write', args: {}, status: 'success', result: 'saved',
  });
});

test('Ask 乐观回复替换原挂起卡，而不是追加重复卡', () => {
  const history: DisplayMessage[] = [{
    id: 'ask-old', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '继续吗？', answered: false }],
  }];
  const optimistic: DisplayMessage = {
    id: 'ask-new', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '继续吗？', answered: true, reply: '继续' }],
  };

  const visible = buildSeatDisplayHistory(history, optimistic);

  assert.equal(visible.length, 1);
  assert.deepEqual(visible[0].blocks, optimistic.blocks);
});

test('Ask 乐观回复即使短暂存在于历史和 runner 两处也只显示一次', () => {
  const pending: DisplayMessage = {
    id: 'ask-old', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '选择发布方式', answered: false }],
  };
  const optimistic: DisplayMessage = {
    id: 'ask-new', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '选择发布方式', answered: true, reply: '稳定发布' }],
  };

  const visible = buildSeatDisplayHistory([pending, optimistic], optimistic);

  assert.equal(visible.length, 1);
  assert.deepEqual(visible[0].blocks, optimistic.blocks);
});

test('Ask 已回答历史与 resume runner 重叠时仍只显示一张卡', () => {
  const persisted: DisplayMessage = {
    id: 'ask-persisted', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '选择发布方式', answered: true, reply: '稳定发布' }],
  };
  const optimistic: DisplayMessage = {
    id: 'ask-optimistic', role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '选择发布方式', answered: true, reply: '稳定发布' }],
  };

  const visible = buildSeatDisplayHistory([persisted], optimistic);

  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, persisted.id);
  assert.deepEqual(visible[0].blocks, optimistic.blocks);
});

test('同样的问题再次出现时，旧回答仍对应旧卡，实时续传接管新检查点', () => {
  const question = '继续吗？';
  const first: DisplayMessage = { id: 'first', role: 'assistant', content: '第一部分',
    blocks: [{ kind: 'ask', question, answered: true, reply: '继续' }] };
  const second: DisplayMessage = { id: 'second', role: 'assistant', content: '第二部分',
    blocks: [{ kind: 'ask', question, answered: false }] };
  const optimistic: DisplayMessage = { id: 'local-answer', role: 'assistant', content: '',
    replyToQuestionMessageId: first.id, blocks: first.blocks };
  const visible = buildSeatDisplayHistory([first, second], optimistic);

  assert.equal(visible[1], second);
  assert.deepEqual(seatHistoryBeforeLive(visible, optimistic, true), [first]);
  assert.deepEqual(seatHistoryBeforeLive(visible, optimistic, false), [first, second]);
});

test('工位外部输入落盘后接管同一运行的乐观消息，正文相同的其他输入保留', () => {
  const history = contextToDisplay([
    { role: 'user', content: '检查交付', inputMessageId: 'run-earlier' },
    { role: 'user', content: '检查交付', inputMessageId: 'run-current' },
  ]);
  const optimistic: DisplayMessage = { id: 'external-run-current', role: 'user',
    content: '检查交付', inputMessageId: 'run-current' };
  const visible = buildSeatDisplayHistory(history, optimistic);
  assert.equal(visible.length, 2);
  assert.equal(visible[1].id, history[1].id);
  assert.equal(visible[1].sourceIndex, 1);
});

test('输入尚未持久化时保留乐观内容，不按正文或其他运行的身份误合并', () => {
  const history = contextToDisplay([{ role: 'user', content: '检查交付', inputMessageId: 'run-earlier' }]);
  const optimistic: DisplayMessage = { id: 'external-run-current', role: 'user',
    content: '检查交付', inputMessageId: 'run-current' };
  assert.equal(buildSeatDisplayHistory(history, optimistic).length, 2);
  const legacy = contextToDisplay([{ role: 'user', content: '检查交付' }]);
  assert.equal(buildSeatDisplayHistory(legacy, optimistic).length, 2);
});
