import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import type { SeatTurn } from './seat-turn-projection';
import type { FeedMsg } from './room-stream-events';

registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { default: SeatTurnCard } = await import('./SeatTurnCard');
const { default: RoomFeedRow } = await import('./RoomFeedRow');
const { default: RoomTimeline } = await import('./RoomTimeline');
const { default: CycloneStreamFeedback } = await import('./CycloneStreamFeedback');

test('sampled dispatch writing copy can rotate without displaying an invented timer', ({ mock }) => {
  mock.method(Date, 'now', () => 10_000);
  const renderCopy = (elapsedSeconds?: number) => renderToStaticMarkup(createElement(LocaleProvider, null,
    createElement(CycloneStreamFeedback, { status: { phase: 'model-output', copySeed: 'dispatch-a', elapsedSeconds } })));
  const phrase = (html: string) => html.match(/stream-feedback__copy--rotate">([^<]+)/)?.[1];
  const first = renderCopy();
  assert.ok(phrase(first));
  assert.doesNotMatch(first, /\b0s\b/);
  assert.equal(phrase(renderCopy(1)), phrase(first));
  assert.notEqual(phrase(renderCopy(6)), phrase(first));
  assert.match(renderCopy(6), /\b6s\b/);
});

const turn: SeatTurn = {
  id: 'seat-turn-fixture', messages: [], reasoning: '工位思考记录', finalContent: '工位最终答复',
  workSegments: [
    { content: '工位操作前说明', blocks: [] },
    { content: '', blocks: [{ kind: 'tool', tool: 'read_file', args: { path: 'fixture.md' },
      result: '工位核验结果', status: 'success' }] },
    { content: '工位操作后说明', blocks: [] },
  ],
};

function renderSeat(streaming = false, source = turn) {
  return renderToStaticMarkup(createElement(LocaleProvider, null, createElement(SeatTurnCard, {
    turn: source, dispatches: [], onAskReply: () => {}, streaming,
  })));
}

const room: FeedMsg = {
  key: 'room-turn-fixture', speaker: '核验工位', isHuman: false, content: '群聊最终答复',
  reasoning: '群聊思考记录', tools: [], segments: [
    { kind: 'text', content: '群聊操作前说明' },
    { kind: 'tools', tools: [{ tool: 'run_command', args: { command: 'fixture-only' },
      result: '群聊核验结果', status: 'success' }] },
    { kind: 'text', content: '群聊最终答复' },
  ],
};

function renderRoom(streaming = false, failed = false, source = room) {
  const noop = () => {};
  const message: FeedMsg = { ...source, streaming, segments: source.segments?.map(segment => failed && segment.kind === 'tools'
    ? { ...segment, tools: segment.tools.map(tool => ({ ...tool, status: 'error' })) } : segment) };
  return renderToStaticMarkup(createElement(LocaleProvider, null, createElement(RoomFeedRow, {
    m: message, idx: 0, prefix: 'fixture', editing: false, editContent: '',
    onEditContent: noop, onStartEdit: noop, onSaveEdit: noop, onCancelEdit: noop, onDelete: noop,
    dispatches: [], highlightedId: null, onDispatchAction: async () => {}, onOpenSeat: noop,
  })));
}

test('running work remains in preview height instead of forcing an unrestricted expansion', () => {
  for (const html of [renderSeat(true), renderRoom(true)]) {
    assert.match(html, /完整高度/);
    assert.match(html, /thinking-card__tool-spinner/);
    assert.doesNotMatch(html, /worklog-body is-expanded/);
  }
});

test('room and seat previews opt in to the same distance-based edge treatment', () => {
  for (const html of [renderSeat(), renderRoom()]) {
    assert.match(html, /reasoning-block__preview-body process-scroll-edges/);
    assert.match(html, /worklog-body process-scroll-edges/);
  }
});

test('failed room work remains visible without replacing the selected preview height', () => {
  const html = renderRoom(false, true);
  assert.match(html, /class="cyclone-room-turn__worklog-summary"[^>]*aria-expanded="true"/);
  assert.match(html, /群聊操作前说明/);
  assert.match(html, /cyclone-room-turn__tool--error/);
  assert.match(html, /群聊最终答复/);
  assert.doesNotMatch(html, /worklog-body is-expanded/);
});

test('answers without earlier reasoning or work do not add an empty separator', () => {
  const seat = renderSeat(false, { ...turn, reasoning: undefined, workSegments: [] });
  const roomAnswer = renderRoom(false, false, { ...room, reasoning: undefined,
    segments: [{ kind: 'text', content: room.content }] });
  for (const html of [seat, roomAnswer]) {
    assert.doesNotMatch(html, /answer--separated|worklog-summary|reasoning-block--preview/);
    assert.match(html, /最终答复/);
  }
});

test('live room turns take over durable drafts by turn identity without duplicate dividers', () => {
  const noop = () => {};
  const snapshot: FeedMsg = { ...room, turnId: 'same-turn', content: '旧草稿',
    segments: [{ kind: 'text', content: '旧草稿' },
      { kind: 'compaction', id: 'same-compact', summary: '交接', reasoningOffset: 0 }] };
  const live: FeedMsg = { ...snapshot, key: 'live', content: '最新过程', streaming: true,
    segments: [{ kind: 'text', content: '压缩前原文' }, snapshot.segments![1], { kind: 'text', content: '最新过程' }] };
  const html = renderToStaticMarkup(createElement(LocaleProvider, null, createElement(RoomTimeline, {
    history: [snapshot], roundFeed: [live], dispatches: [], highlightedId: null,
    editingMessageIndex: null, editMessageContent: '', onEditContent: noop, onStartEdit: noop,
    onSaveEdit: noop, onCancelEdit: noop, onDelete: noop, onDispatchAction: async () => {}, onOpenSeat: noop,
  })));
  assert.doesNotMatch(html, /旧草稿/);
  assert.equal((html.match(/最新过程/g) ?? []).length, 1);
  assert.equal((html.match(/上下文已压缩 · 查看交接/g) ?? []).length, 1);
});

test('a room acknowledgement and the matching stored human message occupy one row during handoff', () => {
  const noop = () => {};
  const live = { ...room, isHuman: true, speaker: 'You', content: 'same text', timestamp: 92, key: 'local' };
  const html = renderToStaticMarkup(createElement(LocaleProvider, null, createElement(RoomTimeline, {
    history: [{ ...live, key: 'previous', timestamp: 25 }, { ...live, key: 'saved' }], roundFeed: [live],
    dispatches: [], highlightedId: null, editingMessageIndex: null, editMessageContent: '',
    onEditContent: noop, onStartEdit: noop, onSaveEdit: noop, onCancelEdit: noop, onDelete: noop,
    onDispatchAction: async () => {}, onOpenSeat: noop,
  })));
  assert.equal((html.match(/class="chat__message chat__message--user"/g) ?? []).length, 2);
  assert.equal((html.match(/data-cyclone-message="human\/92"/g) ?? []).length, 1);
});
