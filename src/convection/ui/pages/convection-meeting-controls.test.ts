import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import type { ConvectionPlanInput } from './convection-control-client';

const css = registerHooks({ load(url, context, next) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
const { ConvectionComposerTools } = await import('./ConvectionComposerTools');
const { ConvectionPopover } = await import('./ConvectionPopover');
const { useConvectionMeetingMenu } = await import('./useConvectionMeetingMenu');
css.deregister();

test('arranging a discussion reorders the room, nominates a single member, and starts only on confirmation', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://meeting.test' });
  const { document, HTMLElement, Node, HTMLTextAreaElement, Event, KeyboardEvent } = dom.window;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const globals = { document, window: dom.window, Node, HTMLElement, HTMLTextAreaElement,
    IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} disconnect() {} } };
  for (const [name,value] of Object.entries(globals)) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  // jsdom has no top layer layout. Assert the public ARIA state and exercise focus with real DOM events.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  const plans: ConvectionPlanInput[] = [];
  const moves: number[][] = [];
  const commands: string[] = [];
  const root = createRoot(document.querySelector('main')!);
  function Fixture({ input, room, blocked }: { input: string; room: string; blocked: boolean }) {
    const [ids, setIds] = useState(['A', 'B']);
    const { menu, changeMenu } = useConvectionMeetingMenu(room, input, blocked);
    return [
      createElement(ConvectionPopover, { key: 'overview', label: '会议概况', open: menu === 'overview',
        onOpenChange: open => changeMenu('overview', open), children: null }),
      createElement(ConvectionComposerTools, { key: 'composer', input, ids, agents: [], blocked,
      planOpen: menu === 'plan', commandsOpen: menu === 'commands',
      onPlanOpenChange: open => changeMenu('plan', open),
      onCommandsOpenChange: open => changeMenu('commands', open),
      onMove: (from, to) => {
        moves.push([from,to]);
        const next = [...ids];
        next.splice(to, 0, next.splice(from, 1)[0]);
        setIds(next);
      },
      onStart: plan => plans.push(plan), onCompact: () => commands.push('compact'), onReset: () => commands.push('reset'),
      children: null,
    })];
  }
  const draw = (input = '', room = 'room-a', blocked = false) => act(() =>
    root.render(createElement(LocaleProvider, null, createElement(Fixture, { input, room, blocked }))));
  const button = (name: string) => {
    const result = [...document.querySelectorAll('button')].find(el => !el.closest('[inert]')
      && (el.textContent?.trim().startsWith(name) || el.getAttribute('aria-label') === name));
    assert.ok(result, name);
    return result;
  };
  const click = (name: string) => act(async () => { button(name).click(); });
  const handoff = () => document.querySelector('.conv-plan__handoff')?.textContent;
  try {
    await draw();
    assert.equal(button('安排讨论').textContent?.trim(), '安排讨论');
    assert.equal(button('/ 会议指令').textContent?.trim(), '/ 会议指令');
    await click('安排讨论');
    assert.match(handoff() ?? '', /B 发言后，交还给你/);
    await click('将B前移');
    assert.deepEqual(moves, [[1,0]]);
    assert.deepEqual([...document.querySelectorAll('.conv-seats--plan > li')].map(seat => seat.getAttribute('data-agent-id')), ['B', 'A']);
    assert.match(handoff() ?? '', /A 发言后/);
    await click('点名一位');
    assert.match(handoff() ?? '', /B 发言后/);
    await click('A');
    assert.match(handoff() ?? '', /A 发言后/);
    assert.deepEqual(plans, []);
    await click('开始讨论');
    assert.deepEqual(plans.pop(), { mode: 'single', speakerIds: ['A'] });
    assert.deepEqual(moves, [[1,0]]);

    await click('安排讨论');
    await click('多轮');
    const rounds = document.querySelector<HTMLSelectElement>('select')!;
    assert.deepEqual([...rounds.options].map(option => option.value), ['2','3','4','5']);
    await act(() => { rounds.value = '3'; rounds.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.ok(document.querySelector('[aria-live]')?.textContent?.includes('6'));
    assert.match(handoff() ?? '', /第 3 轮由 A 收尾，再交还给你/);
    await click('开始讨论');
    assert.deepEqual(plans.pop(), { mode: 'multi', rounds: 3 });

    await draw('/');
    assert.equal(button('/ 会议指令').getAttribute('aria-expanded'), 'true');
    await act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });
    assert.equal(document.activeElement, button('/ 会议指令'));
    assert.equal(button('/ 会议指令').getAttribute('aria-expanded'), 'false');
    await draw(''); await draw('/');
    await click('/compact');
    assert.deepEqual(commands, ['compact']);
    await click('/ 会议指令');
    await act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    assert.equal(button('/ 会议指令').getAttribute('aria-expanded'), 'false');
    await click('/ 会议指令'); await click('/reset');
    assert.deepEqual(commands, ['compact','reset']);

    const openMenus = () => [...document.querySelectorAll('[role="dialog"]:not([inert])')]
      .map(dialog => dialog.getAttribute('aria-label'));
    await click('会议概况');
    assert.deepEqual(openMenus(), ['会议概况']);
    await click('安排讨论');
    assert.deepEqual(openMenus(), ['安排讨论']);
    await click('会议概况');
    await draw('/c');
    assert.deepEqual(openMenus(), ['会议指令']);
    await draw('/c', 'room-b');
    assert.deepEqual(openMenus(), []);
    await click('安排讨论');
    await draw('/c', 'room-b', true);
    assert.deepEqual(openMenus(), []);
    await draw('/c', 'room-b');
    assert.deepEqual(openMenus(), []);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
