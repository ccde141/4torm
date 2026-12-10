import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { LocaleContext } from '../../../i18n/locale-context';
import { resolveMessage, type Locale } from '../../../i18n/locale';
import type { ConvectionTurnMessage } from './ConvectionTurnCard';

registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { default: ConvectionTurnCard } = await import('./ConvectionTurnCard');
const { default: ConvectionChairMessage } = await import('./ConvectionChairMessage');
const { default: ConvectionStreamFeedback } = await import('./ConvectionStreamFeedback');

function render(node: ReactNode, locale: Locale = 'zh-CN') {
  const content = locale === 'zh-CN' ? node : createElement(LocaleContext.Provider,
    { value: { locale, setLocale: () => {}, t: (key, values) => resolveMessage(locale, key, values) } }, node);
  return renderToStaticMarkup(createElement(LocaleProvider, null, content));
}

test('public writing feedback rotates within a phase and starts fresh after a tool', () => {
  const phrase = (elapsed: number, visits = 1) => {
    const html = render(createElement(ConvectionStreamFeedback, { status: {
      phase: 'model-output', elapsed, copySeed: 10_000, copyPhaseVisits: { 'model-output': visits },
    } }));
    assert.match(html, /data-stream-glyph="streaming"/);
    return html.match(/stream-feedback__copy--rotate">([^<]+)/)?.[1];
  };
  const opening = phrase(0);
  assert.ok(opening);
  assert.equal(phrase(1_000), opening);
  assert.notEqual(phrase(6_000), opening);
  assert.notEqual(phrase(0, 2), opening);
});

function publicTurn(message: ConvectionTurnMessage, locale: Locale = 'zh-CN') {
  return render(createElement(ConvectionTurnCard, {
    message, messageId: 'public-fixture', onEdit: () => {}, onDelete: () => {},
  }), locale);
}

function chair(message: ComponentProps<typeof ConvectionChairMessage>['message'],
  options: { suppressWaiting?: boolean; locale?: Locale } = {}) {
  return render(createElement(ConvectionChairMessage, {
    message, messageId: 'chair-fixture', suppressWaiting: options.suppressWaiting,
  }), options.locale);
}

const completed: ConvectionTurnMessage = {
  speaker: '核验员', content: '已完成本轮核验。', reasoning: '先比对输入，再核对输出。',
  toolCalls: [
    { tool: 'read_fixture', args: { path: 'fixture-a.md' }, result: '第一项返回已收到', status: 'done' },
    { tool: 'check_fixture', args: { source: 'fixture-source', revision: 2,
      enabled: false, bounds: [0, 20], nested: { count: 3 } }, result: '第二项仍需核对', status: 'error' },
  ],
};

function assertSeparateControls(html: string, mainClass: string, heightClass: string) {
  const main = new RegExp(`<button[^>]*class="${mainClass}"([^>]*)>`).exec(html);
  const height = new RegExp(`<button[^>]*class="${heightClass}"([^>]*)>`).exec(html);
  assert.ok(main && height, 'Both visibility and height controls must exist');
  assert.match(main[1], /aria-expanded="true"/);
  assert.match(height[1], /aria-pressed="false"/);
  const region = /aria-controls="([^"]+)"/.exec(main[1])?.[1];
  assert.ok(region);
  assert.ok(height[1].includes(`aria-controls="${region}"`));
  assert.ok(html.includes(`id="${region}"`));
  const mainEnd = html.indexOf('</button>', main.index);
  assert.ok(mainEnd < height.index, 'The height button must be a sibling, not a nested button');
}

test('public work and reasoning remain visible with independent collapse and height controls', () => {
  const html = publicTurn(completed);
  assertSeparateControls(html, 'convection-turn__process-summary', 'convection-turn__process-height');
  assertSeparateControls(html, 'reasoning-block__header', 'reasoning-block__height-control');
  assert.match(html, /class="convection-turn__process-body process-scroll-edges"[^>]*role="region"/);
  assert.match(html, /先比对输入，再核对输出。/);
  assert.match(html, /第一项返回已收到/);
  assert.match(html, /第二项仍需核对/);
  assert.match(html, /convection-turn__answer--separated/);
  assert.match(html, /class="chat__bubble convection-turn__answer/);
  assert.ok(html.indexOf('convection-turn__footer') > html.indexOf('已完成本轮核验。'));
  assert.match(html, /核验员的发言准备/);
  assert.match(html, /公开发言/);
  assert.ok(html.indexOf('公开发言') > html.indexOf('第二项仍需核对'));
  assert.match(html, /已完成本轮核验。/);
  assert.doesNotMatch(html, /process-body is-expanded|reasoning-block__preview-body is-expanded/);
});

test('public tool order and typed arguments survive presentation without payload changes', () => {
  const before = JSON.stringify(completed);
  const html = publicTurn(completed);
  assert.ok(html.indexOf('read_fixture') < html.indexOf('check_fixture'));
  for (const value of ['fixture-source', '&quot;revision&quot;: 2', '&quot;enabled&quot;: false',
    '&quot;bounds&quot;:', '&quot;nested&quot;:', '&quot;count&quot;: 3']) assert.ok(html.includes(value), value);
  assert.equal(JSON.stringify(completed), before);
});

test('bounded tool details keep their surface outside the scroll layer', () => {
  const html = publicTurn(completed);
  const regions = [...html.matchAll(/class="process-scroll-text-surface convection-turn__tool-detail-surface"><pre class="process-scroll-text process-scroll-edges"[^>]*tabindex="0" role="region" aria-label="([^"]+)"/g)];
  assert.equal(regions.length, 2);
  assert.notEqual(regions[0][1], regions[1][1], 'Parameters and result have distinct keyboard labels');
});

test('a committed compaction creates independent bubbles with separate tools and reasoning', () => {
  const message: ConvectionTurnMessage = { ...completed, content: '新的答复', displayContent: '先前说明新的答复',
    reasoning: '先前思考新的思考', compactions: [{ id: 'compact-one', summary: '交接',
      toolOffset: 1, textOffset: 4, reasoningOffset: 4 }] };
  const original = JSON.stringify(message);
  const html = publicTurn(message);
  assert.equal((html.match(/class="convection-turn__body"/g) ?? []).length, 2);
  const line = html.indexOf('上下文已压缩 · 查看交接');
  assert.ok(html.indexOf('read_fixture') < line);
  assert.ok(html.indexOf('check_fixture') > line);
  assert.ok(html.indexOf('先前思考') < line);
  assert.ok(html.indexOf('新的思考') > line);
  assert.ok(html.indexOf('压缩前片段') < line);
  assert.equal((html.match(/公开发言/g) ?? []).length, 1);
  assert.equal(JSON.stringify(message), original);
});

test('public error and running tools retain their distinct visible statuses', () => {
  const failed = publicTurn(completed);
  assert.match(failed, /convection-turn__tool--error/);
  assert.doesNotMatch(failed, /thinking-card__tool-spinner/);
  const running = publicTurn({ speaker: '核验员', content: '正在核验', streaming: true,
    toolCalls: [{ tool: 'check_fixture', args: { source: 'active-source' }, status: 'running' }] });
  assert.match(running, /convection-turn__tool--running/);
  assert.match(running, /active-source/);
  assert.match(running, /thinking-card__tool-spinner/);
  assert.match(running, /正在核验/);
  assert.match(running, /发言草稿/);
  assert.doesNotMatch(running, /公开发言/);
  const stopped = publicTurn({ ...completed, execution: { status: 'stopped' } });
  assert.match(stopped, /未发布片段/);
  assert.doesNotMatch(stopped, /公开发言/);
  const detached = publicTurn({ ...completed, publicDeliveryUnconfirmed: true });
  assert.match(detached, /发言待确认/);
  assert.doesNotMatch(detached, /公开发言/);
});

test('public plain answers and archived summaries avoid empty process framing', () => {
  const plain = publicTurn({ speaker: '核验员', content: '只有最终结论' });
  assert.match(plain, /只有最终结论/);
  assert.doesNotMatch(plain, /process-summary|answer--separated|reasoning-block/);
  const archive = publicTurn({ speaker: '系统', content: '[会议历史摘要]归档内容',
    reasoning: '不应显示为本轮思考', toolCalls: completed.toolCalls });
  assert.match(archive, /compaction-history__toggle/);
  assert.match(archive, /上下文已压缩 · 查看交接/);
  assert.doesNotMatch(archive, /convection-turn__process|reasoning-block|不应显示为本轮思考/);
});

test('private assistant reasoning uses the same preview while user messages remain plain', () => {
  const assistant = chair({ role: 'assistant', content: '私聊结论', reasoning: '私聊核验思路' });
  assert.match(assistant, /私聊核验思路/);
  assert.match(assistant, /私聊结论/);
  assert.match(assistant, /convection-chair-turn__answer--separated/);
  assertSeparateControls(assistant, 'reasoning-block__header', 'reasoning-block__height-control');
  const user = chair({ role: 'user', content: '请核验这份资料' });
  assert.match(user, /请核验这份资料/);
  assert.doesNotMatch(user, /reasoning-block|process-summary|answer--separated/);
});

test('suppressed private waiting removes the heartbeat indicator without losing received text', () => {
  const message = { role: 'assistant', content: '已接收的私聊内容', streaming: true,
    waitingInfo: { phase: 'llm-waiting' as const, elapsed: 8_000 } };
  const waiting = chair(message);
  assert.match(waiting, /conv__waiting-hint/);
  assert.match(waiting, /thinking-card__tool-spinner/);
  const suppressed = chair(message, { suppressWaiting: true });
  assert.match(suppressed, /已接收的私聊内容/);
  assert.doesNotMatch(suppressed, /conv__waiting-hint|thinking-card__tool-spinner/);
});

test('live status uses its own surface only outside a message bubble', () => {
  const waiting = { streaming: true, content: '', waitingInfo: { phase: 'llm-waiting' as const, elapsed: 8_000 } };
  assert.match(publicTurn({ ...waiting, speaker: '核验员' }), /stream-feedback--floating/);
  const privateWaiting = chair({ ...waiting, role: 'assistant', timestamp: '2026-01-01T00:00:00Z' });
  assert.match(privateWaiting, /stream-feedback--floating/);
  assert.match(privateWaiting, /chat__timestamp/);
  assert.doesNotMatch(privateWaiting, /conv__chair-bubble/);
  const publicWriting = publicTurn({ speaker: '核验员', content: '正在写作', streaming: true,
    streamFeedback: { phase: 'model-output' } });
  assert.match(publicWriting, /convection-turn__answer.*stream-feedback__main/);
  assert.doesNotMatch(publicWriting, /stream-feedback--floating/);
  const privateWriting = chair({ role: 'assistant', content: '正在写作', streaming: true });
  assert.match(privateWriting, /conv__chair-bubble--assistant.*stream-feedback__main/);
  assert.doesNotMatch(privateWriting, /stream-feedback--floating/);
});

test('public and private height buttons follow the selected language', () => {
  const englishPublic = publicTurn(completed, 'en-US');
  const englishPrivate = chair({ role: 'assistant', content: 'Answer', reasoning: 'Reasoning text' }, { locale: 'en-US' });
  for (const html of [englishPublic, englishPrivate]) {
    assert.match(html, />Full height<\/button>/);
    assert.doesNotMatch(html, /完整高度|限高预览/);
  }
  assert.match(publicTurn(completed), />完整高度<\/button>/);
  assert.match(englishPublic, /Speaking preparation by 核验员/);
  assert.match(englishPublic, /Public message/);
  assert.match(chair({ role: 'assistant', content: '结论', reasoning: '思路' }), />完整高度<\/button>/);
});
