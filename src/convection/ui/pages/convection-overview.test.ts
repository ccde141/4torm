import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import type { Agent } from '../../../types';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { ConvectionOverviewHeader } = await import('./ConvectionOverviewHeader');
css.deregister();

test('the meeting overview projects the saved roster, paused plan and failed writes separately', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://overview.test' });
  const { document, HTMLElement, Node, HTMLTextAreaElement, Event } = dom.window;
  const globals = { document, window: dom.window, Node, HTMLElement, HTMLTextAreaElement,
    IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } };
  const old = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(globals)) {
    old.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  const root = createRoot(document.querySelector('main')!);
  const agents = ['A','B','C','Chair'].map(id => ({ id, name: id, status: 'idle', role: '', model: '', description: '' } as Agent));
  const additions: string[] = [];
  let resolveAdd: (ok: boolean) => void;
  let removes = 0;
  const props: ComponentProps<typeof ConvectionOverviewHeader> = {
    session: { id:'room', chairAgentId:'Chair', participantAgentIds:['A'], topic:'Draft', title:'Room',
      messageCount:0, tokenEstimate:0, updatedAt:'' },
    title:'Room', usage:{ title:'Tokens', label:'0' }, open:true, busy:false, agents,
    onOpenWorkspace() {}, onOpenChange() {}, onPause() {}, onResume() {}, onStop() {},
    async onMove() { return true; }, async onRemove() { removes++; return true; },
    onAdd(id) { additions.push(id); return new Promise<boolean>(resolve => { resolveAdd = resolve; }); },
    async onChair() { return true; }, async onTopic() { return true; },
  };
  const draw = () => act(() => root.render(createElement(LocaleProvider, null, createElement(ConvectionOverviewHeader, props))));
  const members = () => [...document.querySelectorAll<HTMLElement>('.conv-overview__members li')].map(el => el.dataset.agentId);
  const button = (name: string) => {
    const found = [...document.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === name || el.textContent === name);
    assert.ok(found, name); return found;
  };
  try {
    await draw();
    const select = document.querySelector<HTMLSelectElement>('.conv-overview__members select')!;
    assert.deepEqual([...select.options].map(option => option.value), ['', 'B','C']);
    await act(() => button('移除A').click());
    assert.equal(removes, 0);
    const add = () => { select.value = 'B'; select.dispatchEvent(new Event('change', { bubbles:true })); };
    await act(() => { add(); add(); });
    assert.deepEqual(additions, ['B']);
    assert.deepEqual(members(), ['A']);
    assert.equal(select.disabled, true);
    await act(async () => { resolveAdd(false); });
    assert.equal(select.disabled, false);
    assert.match(document.querySelector('[role=alert]')!.textContent!, /添加B失败/);
    assert.deepEqual(members(), ['A']);
    await act(add);
    props.session = { ...props.session, participantAgentIds:['A','B'] };
    await act(async () => { resolveAdd(true); });
    await draw();
    assert.deepEqual(members(), ['A','B']);
    assert.match(document.querySelector('.conv-overview__members [role=status]')!.textContent!, /B 已加入/);

    props.plan = { mode:'multi', runId:'run-1', state:'paused', roundIndex:2, totalRounds:2, currentStepIndex:2,
      steps:[{agentId:'A',roundIndex:1,state:'completed'}, {agentId:'C',roundIndex:1,state:'failed'},
        {agentId:'A',roundIndex:2,state:'waiting'}, {agentId:'C',roundIndex:2,state:'waiting'}] };
    props.interruption = '本席连接中断';
    await draw();
    const progress = document.querySelector<HTMLElement>('.conv-round-progress')!;
    assert.equal(progress.closest('[popover]')?.hasAttribute('inert'), true);
    assert.equal(document.querySelector('.conv-overview .conv-round-progress'), null);
    assert.equal(document.querySelector('.conv-overview__members [data-state]'), null);
    assert.match(document.querySelector('.conv-overview__members .conv-overview__hint')?.textContent ?? '', /余下席次会同步更新/);
    assert.equal(progress.querySelector('li:last-child')?.getAttribute('data-state'), 'failed');
    assert.ok(document.querySelector('.conv-overview__interruption')?.textContent?.includes('本席连接中断'));
    props.configurationPending = true;
    await draw();
    assert.equal(button('继续').disabled, true);
    assert.equal(button('停止').disabled, true);
    assert.equal(select.disabled, true);

    props.open = false;
    props.configurationPending = false;
    const waitingSteps = props.plan.steps.map(step => ({ ...step, state: 'waiting' as const }));
    props.plan = { ...props.plan, runId: 'run-2', state: 'running', currentStepIndex: 0, roundIndex: 1, steps: waitingSteps };
    await draw();
    assert.equal(document.querySelector('.conv-round-progress'), null);
    const stepStates = (stepIndex: number, roundIndex: number, states: Array<typeof props.plan.steps[number]['state']>) => {
      props.plan = { ...props.plan!, currentStepIndex: stepIndex, roundIndex,
        steps: waitingSteps.map((step, index) => ({ ...step, state: states[index] ?? 'waiting' })) };
      return draw();
    };
    const lamps = () => [...document.querySelectorAll<HTMLElement>('.conv-round-progress__lamp')]
      .map(el => [el.closest('li')?.dataset.agentId, el.dataset.workTone]);
    const trigger = () => button('本次发言席次');
    await stepStates(0, 1, ['speaking']);
    assert.equal(trigger().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(lamps(), [['A', 'working']]);
    await act(() => trigger().click());
    await stepStates(1, 1, ['completed', 'speaking']);
    assert.equal(trigger().getAttribute('aria-expanded'), 'false');
    await act(() => trigger().click());
    assert.deepEqual(lamps(), [['A', 'success'], ['C', 'working']]);
    await stepStates(2, 2, ['completed', 'completed']);
    assert.deepEqual(lamps(), [['A', 'success'], ['C', 'success']]);
    await stepStates(2, 2, ['completed', 'completed', 'speaking']);
    assert.deepEqual(lamps(), [['A', 'working']]);
    const rounds = document.querySelector<HTMLSelectElement>('.conv-round-progress select')!;
    assert.equal(rounds.value, '2');
    assert.equal(document.querySelector('.conv-round-progress .conv-overview__hint'), null);
    await act(() => { rounds.value = '1'; rounds.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.deepEqual(lamps(), [['A', 'success'], ['C', 'success']]);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of old) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
