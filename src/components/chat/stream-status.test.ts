import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage } from '../../types';
import { MonsoonMessageProjection } from '../../engine/chat/monsoon-projection';
import ExecutionStatusBar from './ExecutionStatusBar';
import { formatStreamStatus, getToolTarget } from './stream-status';

test('stream status uses the same labels for model and long tool waits', () => {
  assert.equal(formatStreamStatus('team-waiting', 0, '数据采集员'), '等待团队成员 · 数据采集员...');
  assert.equal(formatStreamStatus('team-waiting', 0, 'Collector', undefined, 'en-US'), 'Waiting for team members · Collector...');
  assert.equal(formatStreamStatus('llm-waiting', 12), '等待模型响应 12s...');
  assert.equal(formatStreamStatus('model-output', 3), '模型正在生成 3s...');
  assert.equal(formatStreamStatus('tool-exec', 65, 'write_file'), '正在执行 write_file 1m 5s...');
  assert.equal(formatStreamStatus('tool-preparing', 32, 'write_file', 18_432), '正在准备 write_file 参数 32s · 18.0K 字符...');
  assert.equal(formatStreamStatus('queued', 0), '等待 Agent 空闲...');
});

test('stream status supports English without translating tool identifiers', () => {
  assert.equal(formatStreamStatus('llm-waiting', 12, undefined, undefined, 'en-US'), 'Waiting for model response 12s...');
  assert.equal(formatStreamStatus('tool-exec', 65, 'write_file', undefined, 'en-US'), 'Running write_file 1m 5s...');
  assert.equal(formatStreamStatus('tool-preparing', 32, 'write_file', 18_432, 'en-US'), 'Preparing write_file arguments 32s · 18.0K chars...');
});

test('tool target selects common file and command arguments', () => {
  assert.equal(getToolTarget({ filePath: 'src/app.ts', content: 'large payload' }), 'src/app.ts');
  assert.equal(getToolTarget({ command: 'npm test' }), 'npm test');
  assert.equal(getToolTarget({ content: 'do not expose this' }), undefined);
});

test('memory recall is a distinct bilingual phase', () => {
  assert.equal(formatStreamStatus('memory-recalling', 2), 'Agent 回忆中 2s...');
  assert.equal(formatStreamStatus('memory-recalling', 2, undefined, undefined, 'en-US'), 'Agent is recalling memories 2s...');
});

test('memory recall shows one visible phase label and only a useful elapsed time', () => {
  const render = (phaseElapsed?: number, locale: 'zh-CN' | 'en-US' = 'zh-CN') =>
    renderToStaticMarkup(createElement(ExecutionStatusBar, { locale, message: {
      id: 'reply', role: 'assistant', content: '', timestamp: '', streamingPhase: 'memory-recalling', phaseElapsed,
    } }));

  assert.doesNotMatch(render(), /stream-feedback__fact|0s/);
  assert.doesNotMatch(render(0), /stream-feedback__fact|0s/);
  assert.match(render(2), /stream-feedback__copy">召回记忆<\/span>/);
  assert.match(render(2), /stream-feedback__fact" aria-live="off">2s<\/span>/);
  assert.match(render(2, 'en-US'), /stream-feedback__fact" aria-live="off">2s<\/span>/);
});

test('Monsoon holds writing copy for a beat, then rotates and resamples after a tool', () => {
  const opening: ChatMessage = { id: 'run-a', role: 'assistant', timestamp: '', content: '' };
  const projection = new MonsoonMessageProjection([opening], opening.id, 'agent-a', () => 'question');
  const writing = (seconds: number) => {
    const message = { ...projection.messages[0], phaseStartedAt: undefined, phaseElapsed: seconds };
    const html = renderToStaticMarkup(createElement(ExecutionStatusBar, { message }));
    assert.match(html, /data-stream-glyph="streaming"/);
    return html.match(/class="stream-feedback__copy[^"]*">([^<]+)<\/span>/)?.[1];
  };

  projection.apply({ type: 'token', content: '先核对。' });
  const firstCopy = writing(0);
  assert.ok(firstCopy);
  assert.equal(writing(5), firstCopy);
  assert.notEqual(writing(6), firstCopy);

  projection.apply({ type: 'tool-call', tool: 'read_file', args: { path: 'report.md' } });
  const toolHtml = renderToStaticMarkup(createElement(ExecutionStatusBar, { message: projection.messages[0] }));
  assert.match(toolHtml, /<code class="stream-feedback__tool">read_file<\/code>/);
  assert.match(toolHtml, /class="stream-feedback__target" title="report.md">report.md<\/span>/);
  projection.apply({ type: 'tool-result', result: 'ok', ok: true });
  projection.apply({ type: 'token', content: '再总结。' });
  assert.notEqual(writing(0), firstCopy);
});
