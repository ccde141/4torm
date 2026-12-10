import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useWorkspaceNavigation, type PresentWorkspace } from './useWorkspaceNavigation';
import type { WorkflowStoreActions, WorkflowStoreState } from '../hooks/useWorkflowStore';

test('overview is the default, and direct workflow links commit within the panel transition', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://workflow.test' });
  const globals = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const root = createRoot(document.querySelector('main')!);
  const motions: boolean[] = [];
  const present: PresentWorkspace = async (commit, samePanel) => { motions.push(Boolean(samePanel)); commit(); };
  const items = [{ workflowId: 'wf-draft', name: 'Draft', orchestration: 'strict' as const, nodeCount: 2, revision: 'r1', updatedAt: '' }];
  let nav: ReturnType<typeof useWorkspaceNavigation>;
  let loaded = 0;
  let active = true;
  let archivedRun: string | undefined;
  function Fixture() {
    const [workflowId, setWorkflow] = useState('untitled');
    const store = {
      workflowId, orchestration: 'strict', prepareSwitch: async () => {}, cancelLoad() {},
      load: async (id: string, commit: (apply: () => boolean, type: 'strict') => Promise<void>) => {
        loaded++;
        await commit(() => { setWorkflow(id); return true; }, 'strict');
      },
    } as unknown as WorkflowStoreState & WorkflowStoreActions;
    nav = useWorkspaceNavigation(store, items, null, present, active);
    return null;
  }
  const draw = () => act(() => root.render(createElement(Fixture)));
  try {
    localStorage.setItem('tw-last-workflow', 'wf-draft');
    await draw();
    assert.equal(nav!.overview, true);
    assert.equal(loaded, 0);
    await act(() => nav.selectType('handoff'));
    assert.equal(nav!.selectedType, 'handoff');
    assert.equal(nav!.overview, true);
    await act(() => nav.selectWorkflow('wf-draft', { tab: 'records', onShown: () => { archivedRun = 'archived-17'; } }));
    assert.equal(nav!.tab, 'records');
    assert.equal(archivedRun, 'archived-17');
    assert.equal(nav!.visible, true);
    assert.equal(motions.at(-1), false);
    await act(() => nav.selectOverview());
    assert.equal(nav!.overview, true);
    await act(() => nav.selectWorkflow('wf-draft', { tab: 'run' }));
    assert.equal(nav!.tab, 'run');
    assert.equal(loaded, 1);
    active = false;
    await draw();
    active = true;
    await draw();
    assert.equal(nav!.overview, true);
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
