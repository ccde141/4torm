import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { contextToDisplay } from './messageDisplay';
import { publicToFeed } from './room-messages';
import { applyRoomEvent, type RoomEventState } from './room-stream-events';
import { CycloneMessageTime } from './CycloneMessageTime';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { applyExternalPrivateActivity } from './external-private-activity';

test('私聊和群聊重载后保留消息的原始时间', () => {
  const timestamp = '2026-12-02T01:00:00.000Z';
  assert.equal(contextToDisplay([{ role: 'user', content: '消息', timestamp }])[0].timestamp, timestamp);
  assert.equal(publicToFeed([{ speaker: '人类', content: '消息', timestamp: Date.parse(timestamp) }])[0].timestamp,
    Date.parse(timestamp));
  assert.equal(contextToDisplay([{ role: 'user', content: '旧消息' }])[0].timestamp, undefined);
});

test('服务端接收时间替换群聊乐观时间，渲染提供完整时间和旧记录提示', () => {
  const state = { activeSpeaker: '', roundFeed: [{ key: 'one', speaker: '人类', content: '消息',
    isHuman: true, tools: [], timestamp: 1 }], tokenUsage: null } as RoomEventState;
  applyRoomEvent({ type: 'input-accepted', timestamp: 1000 }, state, 'zh-CN');
  assert.equal(state.roundFeed[0].timestamp, 1000);
  const html = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(CycloneMessageTime, { timestamp: 1000 }) }));
  assert.match(html, /dateTime="1970-01-01T00:00:01.000Z"/);
  assert.match(html, /title="[^"]+00:01"/);
  const legacy = renderToStaticMarkup(createElement(LocaleProvider, { children: createElement(CycloneMessageTime) }));
  assert.match(legacy, /时间未记录|Time not recorded/);
  assert.doesNotMatch(legacy, /dateTime=/);
});

test('旁观私聊使用同一条已接收事件的时间', () => {
  const timestamp = '2026-12-02T01:00:00.000Z';
  const activity = applyExternalPrivateActivity(null, { operationId: 'op', runId: 'run', phase: 'seat-chat',
    message: '消息', running: true, latestSeq: 1, truncated: false,
    events: [{ seq: 1, event: { type: 'input-accepted', timestamp } }] }, 'zh-CN');
  assert.equal(activity.timestamp, timestamp);
});
