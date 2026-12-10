import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../../../i18n/locale-context';
import { resolveMessage, type Locale } from '../../../i18n/locale';
import { ConvectionRoomDetails } from './ConvectionRoomDetails';
import type { ConvectionRoomSummary } from './useConvectionConferenceFeed';

const room: ConvectionRoomSummary = {
  id: 'meeting-1', title: '测试会议', topic: '讨论议题', chairAgentId: 'chair',
  participantAgentIds: ['a', 'b'], messageCount: 1, tokenEstimate: 100, updatedAt: '2026-01-01T00:00:00Z',
};
const plan: NonNullable<ConvectionRoomSummary['runPlan']> = {
  mode: 'multi', state: 'running', runId: 'run-a', roundIndex: 2, totalRounds: 3, currentStepIndex: 0,
  steps: [{ agentId: 'a', roundIndex: 2, state: 'speaking' }, { agentId: 'b', roundIndex: 2, state: 'waiting' }],
};

function render(summary: Partial<ConvectionRoomSummary>, disconnected = false, locale: Locale = 'zh-CN') {
  return renderToStaticMarkup(createElement(LocaleContext.Provider, {
    value: { locale, setLocale() {}, t: (key, values) => resolveMessage(locale, key, values) },
    children: createElement(ConvectionRoomDetails, {
      room: { ...room, ...summary }, agents: [{ id: 'a', name: '猫猫' }], disconnected,
    }),
  }));
}

test('room details show progress, update time and usage without conversation content', () => {
  const oldPayload = { runPlan: plan, lastPublicPreview: '旧列表中透出的公开发言',
    publicLatestTokenUsage: { promptTokens: 33_300, completionTokens: 720, totalTokens: 34_020 } };
  const markup = render(oldPayload);
  assert.match(markup, /data-work-tone="working"/);
  assert.match(markup, /猫猫发言中/);
  assert.match(markup, /第 2\/3 轮/);
  assert.match(markup, /<time[^>]*dateTime="2026-01-01T00:00:00Z"[^>]*title="更新于 /i);
  assert.match(markup, />33\.3K<\/span>/);
  assert.doesNotMatch(markup, /meeting-1|讨论议题|旧列表中透出的公开发言/);
  const english = render({}, false, 'en-US');
  assert.match(english, /Idle · 2 members/);
  assert.match(english, /title="Updated /);
  assert.doesNotMatch(render({ updatedAt: 'invalid' }), /<time/);
});

test('a paused room counts waiting seats and shows uncertain status when disconnected', () => {
  const paused = { ...plan, state: 'paused', currentStepIndex: 1 } as const;
  assert.match(render({ runPlan: paused }), /data-work-tone="attention".*已暂停 · 剩 1 席/);
  assert.match(render({ runPlan: { ...plan, state: 'pause_pending' } }), /本席说完暂停 · 猫猫/);
  const disconnected = render({ runPlan: plan }, true);
  assert.match(disconnected, /状态同步中/);
  assert.doesNotMatch(disconnected, /发言中|第 2\/3 轮/);
});

test('assistant activity displays the role and leaves the room metadata visible', () => {
  const markup = render({ activeRound: { round: 'chair', runId: 'chair-a', startedAt: room.updatedAt } });
  assert.match(markup, /data-work-tone="working".*助理回复中/);
  assert.match(markup, /<time/);
  assert.doesNotMatch(markup, /chair-a|空闲|讨论议题/);
});
