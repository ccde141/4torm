import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveConversationItems, archiveDisplay, archivePageDisplay, type ArchiveMessage } from './archive-conversation-view';

test('公开归档工具图片保留结构化引用，不从内容文本猜测图片路径', () => {
  const toolImages = [{ id: 'shot-a', name: 'desktop.png', mimeType: 'image/png', size: 128 }];
  const display = archiveDisplay(JSON.stringify([{ role: 'tool', toolName: 'mcp:observe',
    content: 'metadata', toolImages }]), true, 'node-context', 'public-conversation');
  assert.equal(display.kind, 'messages');
  assert.deepEqual(display.kind === 'messages' ? display.items[0].toolImages : undefined, toolImages);
});

test('会话片段缺少公开内容标识时不显示原始系统上下文，交付读取保持兼容', () => {
  const text = '[{"role":"system","content":"PRIVATE_PROMPT';
  assert.deepEqual(archiveDisplay(text, false, 'node-context'), { kind: 'unavailable' });
  assert.deepEqual(archiveDisplay(text, false, 'meeting'), { kind: 'unavailable' });
  assert.deepEqual(archiveDisplay('实际交付', false, 'output'), { kind: 'fragment', text: '实际交付' });
});

test('已投影会话按消息或受限分片显示，系统角色不能生成消息卡片', () => {
  const text = JSON.stringify([{ role: 'system', content: 'system' }, { role: 'user', content: '人类问题' },
    { role: 'assistant', content: '实际回复' }, { role: 'tool', toolName: 'read_file', content: '实际结果' }]);
  const view = archiveDisplay(text, true, 'node-context', 'public-conversation');
  assert.equal(view.kind, 'messages');
  if (view.kind === 'messages') assert.deepEqual(view.items.map(item => item.role), ['user', 'assistant', 'tool']);
  const fragment = '[{"role":"assistant","content":"可见';
  assert.deepEqual(archiveDisplay(fragment, false, 'node-context', 'public-conversation'), { kind: 'fragment', text: fragment });
});

test('跨页消息只在完整后显示，文本中的引号、换行和花括号不切断消息', () => {
  const messages = [{ role: 'user', content: '你好\n  {\n  }' },
    { role: 'assistant', content: '**结论**\n```js\nconst value = "\\""\n```' },
    { role: 'tool', toolName: 'read_file', content: '{"path":"example.txt"}' }];
  const text = JSON.stringify(messages, null, 2);
  for (let cut = 1; cut < text.length; cut++) {
    const left = archivePageDisplay(text.slice(0, cut), false, 'node-context', 'public-conversation');
    const right = archivePageDisplay(text.slice(cut), false, 'node-context', 'public-conversation', left.carry);
    const parsed = [left, right].flatMap(page => page.display.kind === 'messages' ? page.display.items : []);
    assert.deepEqual(parsed, messages, `cut at ${cut}`);
  }
});

test('超大单条记录保留分页原文，后续消息仍可阅读', () => {
  const following = { role: 'assistant', content: '后续答复' };
  const text = JSON.stringify([{ role: 'tool', content: 'a'.repeat(160_000) }, following], null, 2);
  let carry = '';
  const visible: ArchiveMessage[] = [];
  for (let offset = 0; offset < text.length; offset += 16_384) {
    const fragment = text.slice(offset, offset + 16_384);
    const page = archivePageDisplay(fragment, false, 'node-context', 'public-conversation', carry);
    carry = page.carry;
    assert.ok(carry.length <= 128 * 1024);
    if (page.display.kind === 'messages') visible.push(...page.display.items);
    else assert.deepEqual(page.display, { kind: 'fragment', text: fragment });
  }
  assert.deepEqual(visible, [following]);
});

test('相邻工具记录按对话范围折叠，相同工具名称不合并成一次调用', () => {
  const first: ArchiveMessage = { role: 'tool', toolName: 'read_file', scope: 'public', content: '{"path":"a"}' };
  const second: ArchiveMessage = { ...first, content: 'a' };
  const chair: ArchiveMessage = { ...first, scope: 'chair', content: 'b' };
  const reply: ArchiveMessage = { role: 'assistant', scope: 'chair', content: '结论' };
  assert.deepEqual(archiveConversationItems([first, second, chair, reply, chair]), [
    { kind: 'tools', messages: [first, second], index: 0 },
    { kind: 'tools', messages: [chair], index: 2 },
    { kind: 'message', message: reply, index: 3 },
    { kind: 'tools', messages: [chair], index: 4 },
  ]);
});

test('节点归档只折叠明确的中途发言，询问是独立时间线项目', () => {
  const work: ArchiveMessage = { role: 'assistant', content: '先读取', workNote: true };
  const tool: ArchiveMessage = { role: 'tool', toolName: 'read_file', content: '已核对' };
  const answer: ArchiveMessage = { role: 'assistant', content: '两项资料都已确认' };
  const ask: ArchiveMessage = { role: 'assistant', content: '先处理哪项？', question: { options: ['甲'], reply: '甲' } };
  assert.deepEqual(archiveConversationItems([work, tool, answer, ask, tool], true), [
    { kind: 'tools', messages: [work, tool], index: 0 },
    { kind: 'message', message: answer, index: 2 },
    { kind: 'question', message: ask, index: 3 },
    { kind: 'tools', messages: [tool], index: 4 },
  ]);
  const pages = JSON.stringify([work, tool, answer, ask], null, 2);
  const cut = pages.indexOf('"options"') + 3;
  const first = archivePageDisplay(pages.slice(0, cut), false, 'node-context', 'public-conversation');
  const next = archivePageDisplay(pages.slice(cut), false, 'node-context', 'public-conversation', first.carry);
  assert.deepEqual(next.display, { kind: 'messages', items: [ask] });
  assert.deepEqual(archiveConversationItems([work], true), [{ kind: 'tools', messages: [work], index: 0 }]);
  assert.deepEqual(archiveConversationItems([work, ask]).map(item => item.kind), ['message', 'message']);
});
