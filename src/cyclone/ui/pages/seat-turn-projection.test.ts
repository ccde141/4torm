import assert from 'node:assert/strict';
import test from 'node:test';
import { contextToDisplay, type DisplayMessage } from './messageDisplay.js';
import { applySeatEvent, emptyLive } from './seat-stream-events.js';
import {
  createLiveSeatTurn,
  projectSeatTimeline,
  seatReplyId,
} from './seat-turn-projection.js';

function assistant(id: string, sourceIndex: number, content = '', tool?: string): DisplayMessage {
  return {
    id, sourceIndex, role: 'assistant', content,
    ...(tool ? { blocks: [{ kind: 'tool', tool, args: {}, status: 'success' as const }] } : {}),
  };
}

test('连续 Assistant 原生记录合并为一个有序工作回合', () => {
  const timeline = projectSeatTimeline([
    { id: 'u1', sourceIndex: 0, role: 'user', content: '开始' },
    assistant('a1', 1, '先检查'),
    assistant('a2', 2, '', 'read_file'),
    assistant('a3', 4, '已经找到问题'),
    assistant('a4', 5, '', 'write_file'),
    assistant('a5', 7, '修复完成'),
  ]);

  assert.equal(timeline.length, 2);
  assert.equal(timeline[1].kind, 'turn');
  if (timeline[1].kind !== 'turn') return;
  assert.deepEqual(timeline[1].turn.workSegments.map(segment => ({
    content: segment.content,
    tools: segment.blocks.map(block => block.kind === 'tool' ? block.tool : block.kind),
  })), [
    { content: '先检查', tools: [] },
    { content: '', tools: ['read_file'] },
    { content: '已经找到问题', tools: [] },
    { content: '', tools: ['write_file'] },
  ]);
  assert.equal(timeline[1].turn.finalContent, '修复完成');
  assert.equal(timeline[1].turn.actionMessage?.sourceIndex, 7);
});

test('用户和可见系统记录是回合硬边界', () => {
  const timeline = projectSeatTimeline([
    assistant('a1', 0, '第一轮'),
    { id: 's1', sourceIndex: 1, role: 'system', content: '归档摘要' },
    assistant('a2', 2, '第二轮'),
    { id: 'u1', sourceIndex: 3, role: 'user', content: '继续' },
    assistant('a3', 4, '第三轮'),
  ]);

  assert.deepEqual(timeline.map(item => item.kind), ['turn', 'message', 'turn', 'message', 'turn']);
});

test('仅有工具的内部记录没有顶层编辑删除归属', () => {
  const timeline = projectSeatTimeline([assistant('a1', 3, '', 'run_command')]);

  assert.equal(timeline[0].kind, 'turn');
  if (timeline[0].kind !== 'turn') return;
  assert.equal(timeline[0].turn.finalContent, '');
  assert.equal(timeline[0].turn.actionMessage, undefined);
});

test('实时片段使用与历史相同的工作过程和最终回答规则', () => {
  const turn = createLiveSeatTurn([
    { content: '准备读取', blocks: [{ kind: 'tool', tool: 'read_file', args: {}, status: 'success' }] },
    { content: '读取完成', blocks: [] },
  ], '分析路径');

  assert.equal(turn.reasoning, '分析路径');
  assert.deepEqual(turn.workSegments.map(segment => segment.content), ['准备读取', '']);
  assert.equal(turn.finalContent, '读取完成');
  assert.equal(turn.actionMessage, undefined);
});

test('只有询问时仍然显示外层询问卡，不生成工具过程或空回复', () => {
  const timeline = projectSeatTimeline([{
    id: 'ask', sourceIndex: 2, role: 'assistant', content: '',
    blocks: [{ kind: 'ask', question: '继续吗？', answered: false }],
  }]);

  assert.equal(timeline[0].kind, 'turn');
  if (timeline[0].kind !== 'turn') return;
  assert.equal(timeline[0].turn.finalContent, '');
  assert.deepEqual(timeline[0].turn.workSegments, []);
  assert.deepEqual(timeline[0].turn.questions, [{ kind: 'ask', question: '继续吗？', answered: false }]);
});

test('真实流式序列只内收后来执行普通工具的文本，询问保留最后的外层答复', () => {
  const live = emptyLive();
  applySeatEvent({ type: 'token', content: '先查看文件。' }, live);
  applySeatEvent({ type: 'tool-call', tool: 'read_file', args: {} }, live);
  applySeatEvent({ type: 'tool-result', tool: 'read_file', result: '核对完毕', ok: true }, live);
  applySeatEvent({ type: 'token', content: '已查到两种可选方案。' }, live);
  const beforeAsk = createLiveSeatTurn(live.segments);
  applySeatEvent({ type: 'ask', question: '选哪种方案？', options: ['方案 A'] }, live);
  const turn = createLiveSeatTurn(live.segments);

  assert.equal(turn.finalContent, beforeAsk.finalContent);
  assert.equal(turn.finalContent, '已查到两种可选方案。');
  assert.deepEqual(turn.workSegments, beforeAsk.workSegments);
  assert.equal(turn.questions?.[0].question, '选哪种方案？');
});

test('原生落盘的询问保留发言位置，回答后执行的工具归入后续回合', () => {
  const turns = projectSeatTimeline(contextToDisplay([
    { role: 'user', content: '开始' },
    { role: 'assistant', content: '这条普通发言可以编辑。' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'ask', name: 'ask', arguments: '{"question":"继续吗？"}' },
      { id: 'cancelled', name: 'run_command', arguments: '{}' }] },
    { role: 'tool', content: '（因等待用户回复而取消，未执行）', toolCallId: 'cancelled', toolOk: false },
    { role: 'tool', content: '继续', toolCallId: 'ask' },
    { role: 'assistant', content: '按你选的方案处理。', toolCalls: [{ id: 'read', name: 'read_file', arguments: '{}' }] },
    { role: 'tool', content: '已处理', toolCallId: 'read' },
    { role: 'assistant', content: '完成。' },
  ])).flatMap(item => item.kind === 'turn' ? [item.turn] : []);

  assert.equal(turns.length, 2);
  assert.equal(turns[0].finalContent, '这条普通发言可以编辑。');
  assert.equal(turns[0].actionMessage?.sourceIndex, 1);
  assert.equal(turns[0].questions?.[0].reply, '继续');
  assert.equal(turns[0].workSegments[0].blocks[0].kind, 'tool');
  assert.equal(turns[1].workSegments[0].content, '按你选的方案处理。');
  assert.equal(turns[1].finalContent, '完成。');
  assert.equal(turns[1].actionMessage?.sourceIndex, 7);
  assert.notEqual(turns[0].id, turns[1].id);
});

test('与询问共用一条原生协议记录的可见正文不会挂上删除整个询问的操作', () => {
  const [item] = projectSeatTimeline(contextToDisplay([{ role: 'assistant', content: '进展已梳理。',
    toolCalls: [{ id: 'ask', name: 'ask', arguments: '{"question":"现在继续吗？"}' }] }]));

  assert.equal(item.kind, 'turn');
  if (item.kind !== 'turn') return;
  assert.equal(item.turn.finalContent, '进展已梳理。');
  assert.equal(item.turn.actionMessage, undefined);
});

test('压缩后的仅询问阶段仍独立呈现', async () => {
  const { compactedSeatTurns } = await import('./compacted-turns');
  const turn = createLiveSeatTurn([
    { content: '压缩前的回复', blocks: [] },
    { content: '', blocks: [], compaction: { id: 'compact', summary: '摘要' } },
    { content: '', blocks: [{ kind: 'ask', question: '继续吗？', answered: false }] },
  ]);
  const [before, after] = compactedSeatTurns(turn);

  assert.equal(before.turn.questions, undefined);
  assert.equal(after.turn.questions?.[0].question, '继续吗？');
});

test('the same accepted input owns the streamed, checkpointed and saved reply', () => {
  const pending: DisplayMessage = { id: 'local', inputMessageId: 'run-42', role: 'user', content: 'hello' };
  const stored = { ...pending, id: 'active-d11' };
  for (const assistantMessages of [[assistant('a1', 1, '', 'read_file')],
    [assistant('a1', 1, '', 'read_file'), assistant('a2', 3, 'ready')]]) {
    const reply = projectSeatTimeline([stored, ...assistantMessages]).at(-1);
    assert.equal(reply?.kind === 'turn' && reply.turn.id, seatReplyId(pending));
  }
  assert.notEqual(seatReplyId(stored), seatReplyId({ ...stored, inputMessageId: 'another-input' }));
});
