import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '../../../i18n/LocaleContext';
import { createCycloneComposerDrafts } from './cyclone-composer-drafts';
import { supervisorStreamKey } from './supervisor-client';
import { useCycloneContextOperation } from './useCycloneContextOperation';
import { useRoomStreamRunners } from './useRoomStreamRunners';
import { useSupervisorStreamRunners } from './useSupervisorStreamRunners';

const loader = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { CycloneComposerFields } = await import('./CycloneComposerFields');
loader.deregister();

const noop = () => {};
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(t: TestContext) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  Object.defineProperty(dom.window.HTMLElement.prototype, 'hidePopover', { value: noop, configurable: true });
  Object.defineProperties(dom.window.HTMLTextAreaElement.prototype, {
    attachEvent: { value: noop }, detachEvent: { value: noop },
  });
  const root = createRoot(dom.window.document.querySelector('#root')!);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return root;
}

test('supervisor switches preserve each workshop queue and late admission clears only its original revision', async t => {
  const root = fixture(t);
  const response = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', () => response.promise);
  let runners!: ReturnType<typeof useSupervisorStreamRunners>;
  function Fixture({ workshopId }: { workshopId: string }) {
    runners = useSupervisorStreamRunners(workshopId, true, 'zh-CN');
    return null;
  }
  const drafts = createCycloneComposerDrafts();
  const first = supervisorStreamKey('first');
  const second = supervisorStreamKey('second');
  drafts.set('first', 'supervisor', 'before send');
  const current = drafts.get('first', 'supervisor')!;
  await act(async () => root.render(createElement(Fixture, { workshopId: 'first' })));
  await act(async () => runners.startStream({ workshopId: 'first', seatId: first, action: 'chat', text: current.text,
    optimisticUser: null, submission: drafts.submit('first', 'supervisor', current) }));
  assert.equal(runners.enqueue(first, 'first queued'), true);
  await act(async () => root.render(createElement(Fixture, { workshopId: 'second' })));
  assert.equal(runners.getRunner(second), undefined);
  assert.deepEqual(runners.getQueue(second), []);
  assert.equal(runners.enqueue(second, 'second queued'), true);
  drafts.set('first', 'supervisor', 'new text');
  drafts.set('second', 'supervisor', 'other text');
  await act(async () => {
    response.resolve(new Response('data: {"type":"input-accepted"}\n\ndata: {"type":"done"}\n\n'));
    await settle();
  });
  await act(async () => root.render(createElement(Fixture, { workshopId: 'first' })));
  assert.equal(runners.getRunner(first)?.done, true);
  assert.deepEqual(runners.getQueue(first), ['first queued']);
  assert.deepEqual(runners.getQueue(second), ['second queued']);
  assert.equal(drafts.get('first', 'supervisor')?.text, 'new text');
  assert.equal(drafts.get('second', 'supervisor')?.text, 'other text');
});

test('room queue handoff restores input on disconnect before admission, but not after admission', async t => {
  const root = fixture(t);
  const responses = [
    new Response('data: {"type":"execution-start","operationId":"operation","runId":"run"}\n\n'),
    new Response('data: {"type":"input-accepted"}\n\ndata: {"type":"error","message":"Model failed"}\n\n'),
  ];
  t.mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    assert.ok(response);
    return response;
  });
  let runners!: ReturnType<typeof useRoomStreamRunners>;
  function Fixture() {
    runners = useRoomStreamRunners(noop, noop);
    return null;
  }
  await act(async () => root.render(createElement(Fixture)));
  const drafts = createCycloneComposerDrafts();
  drafts.set('workshop', 'room:room', 'still editing');
  runners.enqueue('room', 'first queued');
  runners.enqueue('room', 'following queued');
  const sendNext = () => {
    const text = runners.dequeue('room')!;
    runners.startRound('workshop', 'room', text,
      drafts.submitQueued('workshop', 'room:room', text, () => runners.takeAllQueued('room')));
  };
  await act(async () => { sendNext(); await settle(); });
  assert.equal(runners.getRunner('room')?.done, true);
  assert.equal(drafts.get('workshop', 'room:room')?.text, 'first queued\nfollowing queued\nstill editing');
  assert.deepEqual(runners.getQueue('room'), []);
  runners.clearIfDone('room');
  drafts.set('workshop', 'room:room', 'new draft');
  runners.enqueue('room', 'accepted');
  runners.enqueue('room', 'send later');
  await act(async () => { sendNext(); await settle(); });
  assert.equal(drafts.get('workshop', 'room:room')?.text, 'new draft');
  assert.deepEqual(runners.getQueue('room'), ['send later']);
});

test('an acknowledged compact command clears the original draft even if its panel was closed', async t => {
  const root = fixture(t);
  const response = Promise.withResolvers<void>();
  let operation!: ReturnType<typeof useCycloneContextOperation>;
  function Fixture() {
    operation = useCycloneContextOperation('first', async () => {
      assert.fail('A closed panel must not reload');
    });
    return null;
  }
  const drafts = createCycloneComposerDrafts();
  drafts.set('workshop', 'seat:seat', '/compact');
  const draft = drafts.get('workshop', 'seat:seat')!;
  await act(async () => root.render(createElement(LocaleProvider, null, createElement(Fixture))));
  let result!: Promise<'completed' | 'stopped' | 'failed'>;
  await act(async () => {
    result = operation.run('compact', () => response.promise, drafts.submit('workshop', 'seat:seat', draft).accept);
  });
  await act(async () => root.render(null));
  await act(async () => { response.resolve(); await result; });
  assert.equal(drafts.get('workshop', 'seat:seat'), undefined);
});

test('selecting, cancelling and running a menu command all preserve a nonempty draft', async t => {
  const root = fixture(t);
  const commands: string[] = [];
  function Fixture() {
    const [input, onInput] = useState('Unsent draft');
    return createElement(CycloneComposerFields, {
      inputRef: useRef<HTMLTextAreaElement>(null), input, onInput, label: 'Input', placeholder: '',
      busy: false, onSend: () => assert.fail('A staged command must not send the draft'),
      onCommand: command => commands.push(command),
      children: submit => createElement('button', { id: 'send', onClick: submit }, 'Send'),
    });
  }
  await act(async () => root.render(createElement(LocaleProvider, null, createElement(Fixture))));
  const input = document.querySelector('textarea')!;
  const compact = [...document.querySelectorAll('button')].find(button => button.querySelector('code')?.textContent === '/compact')!;
  await act(async () => compact.click());
  assert.equal(input.value, '/compact');
  assert.deepEqual(commands, []);
  const cancel = [...document.querySelectorAll('button')].find(button => button.textContent === '返回草稿')!;
  await act(async () => cancel.click());
  assert.equal(input.value, 'Unsent draft');
  for (const key of ['Backspace', 'Delete', 'Escape']) {
    await act(async () => compact.click());
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await act(async () => input.dispatchEvent(event));
    assert.equal(event.defaultPrevented, true);
    assert.equal(input.value, 'Unsent draft');
    assert.equal(input.readOnly, false);
    assert.equal(document.activeElement, input);
  }
  await act(async () => compact.click());
  await act(async () => document.querySelector<HTMLButtonElement>('#send')!.click());
  assert.deepEqual(commands, ['/compact']);
  assert.equal(input.value, 'Unsent draft');
});

test('unsent workspace text survives a new composer store in the same window', async t => {
  fixture(t);
  const drafts = createCycloneComposerDrafts();
  drafts.set('one', 'seat:member', '  第一行\n第二行 ');
  drafts.set('one', 'chair:member', 'assistant draft');
  drafts.set('two', 'seat:member', 'other workspace');
  const restored = createCycloneComposerDrafts();
  assert.equal(restored.get('one', 'seat:member')?.text, '  第一行\n第二行 ');
  assert.equal(restored.get('two', 'seat:member')?.text, 'other workspace');
  restored.submit('one', 'seat:member', restored.get('one', 'seat:member')!).accept();
  restored.clearWorkshop('two');
  const reopened = createCycloneComposerDrafts();
  assert.equal(reopened.get('one', 'seat:member'), undefined);
  assert.equal(reopened.get('one', 'chair:member')?.text, 'assistant draft');
  assert.equal(reopened.hasWorkshop('two'), false);
});
