import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../i18n/LocaleContext';
import type { Agent, AgentConfig } from '../../types';

const css = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { default: AgentConfigModal } = await import('./AgentConfigModal');
const { default: AgentWorkStyleControl } = await import('./AgentWorkStyleControl');
css.deregister();

test('Agent prompt settings display the legacy default and save explicit profile changes', async t => {
  const dom = new JSDOM('<main></main>', { url: 'http://localhost' });
  const { document, Event } = dom.window;
  const globals = { window: dom.window, document, Event, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const agent = { id: 'fixture', name: 'Fixture', model: 'test:model', role: '作者', description: '',
    config: { rolePrompt: '保留角色原文', toolMode: 'selected', tools: [], skills: [] } } as Agent;
  const payloads: AgentConfig[] = [];
  const quickSaves: Array<{ config: AgentConfig; profileOnly?: boolean; preserveToolGrants?: boolean }> = [];
  let rejectQuickSave = false;
  t.mock.method(globalThis, 'fetch', async (url: string, request?: RequestInit) => {
    if (url === '/api/tools/catalog') return Response.json({ tools: [] });
    if (url === '/api/skills/list') return Response.json([]);
    if (url === '/api/model-runtime/configuration') return Response.json({ providers: [], activeModel: '' });
    assert.equal(url, '/api/agents/fixture/config');
    assert.equal(request?.method, 'PUT');
    const payload = JSON.parse(String(request?.body));
    if (payload.profileOnly) {
      quickSaves.push(payload);
      if (rejectQuickSave) return Response.json({ error: 'Request denied' }, { status: 409 });
      return Response.json({ ...agent, config: { ...agent.config, ...payload.config } });
    }
    payloads.push(payload.config);
    return Response.json({ ...agent, config: payload.config });
  });

  const root = createRoot(document.querySelector('main')!);
  const render = (key: string, config = agent.config) => act(() => root.render(createElement(LocaleProvider, null,
    createElement(AgentConfigModal, { key, mode: 'embedded', agent: { ...agent, config }, tab: 'prompt',
      onClose() {}, onSave() {} }))));
  const select = (value: string) => document.querySelector<HTMLInputElement>(`input[type=radio][value=${value}]`)!;
  const save = () => act(() => document.querySelector<HTMLButtonElement>('.config-btn-save')!.click());
  try {
    await render('legacy');
    assert.equal(document.querySelector('legend')?.textContent, 'Agent 工作风格');
    assert.equal(document.querySelectorAll('input[type=radio]').length, 3);
    assert.equal(select('balanced').checked, true);
    await save();
    assert.equal(Object.hasOwn(payloads[0], 'promptProfile'), false);

    await render('pick');
    await act(() => select('creative').click());
    assert.equal(select('creative').checked, true);
    await save();
    assert.equal(payloads[1].promptProfile, 'creative');
    assert.equal(payloads[1].rolePrompt, '保留角色原文');

    await render('reopen', payloads[1]);
    assert.equal(select('creative').checked, true);
    await act(() => select('balanced').click());
    await save();
    assert.equal(payloads[2].promptProfile, 'balanced');

    await render('reopen', { ...agent.config, promptProfile: 'rigorous' });
    assert.equal(select('rigorous').checked, true);
    assert.equal(document.querySelector('textarea')?.value, '保留角色原文');

    let currentAgent = agent;
    const renderQuick = () => root.render(createElement(LocaleProvider, null,
      createElement(AgentWorkStyleControl, { agent: currentAgent, onSaved(id, profile) {
        assert.equal(id, agent.id);
        currentAgent = { ...agent, config: { ...agent.config, promptProfile: profile } };
        renderQuick();
      } })));
    const choose = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === label)!;
    await act(renderQuick);
    assert.equal(choose('均衡回应').getAttribute('aria-pressed'), 'true');
    await act(() => choose('独特构想').click());
    assert.deepEqual(quickSaves[0], { config: { promptProfile: 'creative' },
      profileOnly: true, preserveToolGrants: true });
    assert.equal(choose('独特构想').getAttribute('aria-pressed'), 'true');
    assert.match(document.querySelector('[role=status]')?.textContent ?? '', /已保存/);
    rejectQuickSave = true;
    await act(() => choose('严谨执行').click());
    assert.equal(choose('独特构想').getAttribute('aria-pressed'), 'true');
    assert.equal(choose('严谨执行').getAttribute('aria-pressed'), 'false');
    assert.match(document.querySelector('[role=alert]')?.textContent ?? '', /工作风格保存失败.*Request denied/);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
