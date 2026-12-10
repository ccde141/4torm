import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

test('实际应用保留原工区直到目标加载完成，快速改选只提交最新目标', async () => {
  const source = fs.readFileSync('src/App.tsx', 'utf8');
  const parsed = ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let handler: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === 'handleNavigate') handler = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  assert.ok(handler);
  const compiled = ts.transpileModule(`const navigate = ${handler.getText(parsed)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const create = new Function('PAGE_TITLES', 'activePageRef', 'setAtmosphereScene', 'setActivePage', 'setNavigationTarget',
    'setRequestedPage', 'setNavigationError', 'navigationRevision', 'routeTransition', 'workspaceViewport', 'prepareWorkspaceDeparture', 'preloadWorkspacePage',
    'document', 'CSS', 'window', 'flushSync',
    `${compiled}\nreturn navigate;`);
  let page = 'agent';
  let selected = page;
  let error: string | null = null;
  const scenes: string[] = [];
  const revision = { current: 0 };
  const activePage = { current: page };
  const transition = { current: null };
  const pages = Object.fromEntries(['agent', 'chat', 'convection', 'cyclone', 'tradewind', 'tide'].map(id => [id, {}]));
  const navigate = (target: string, document = {}, pending?: Promise<void>) => create(pages, activePage, (scene: string) => scenes.push(scene),
    (next: string) => { page = next; }, () => {}, (next: string) => { selected = next; }, (failure: string | null) => { error = failure; },
    revision, transition, { current: {} }, () => () => {}, () => pending, document, { supports: () => true }, { matchMedia: () => ({ matches: false }) },
    (update: () => void) => update())(target);

  for (const target of ['convection', 'cyclone', 'chat', 'convection', 'agent', 'tradewind', 'tide', 'agent']) await navigate(target);
  assert.deepEqual(scenes, ['convection', 'cyclone', 'monsoon', 'convection', 'console', 'tradewind', 'tide', 'console']);

  const updates: Array<() => void> = [];
  const capture = { startViewTransition: ({ update }: { update: () => void }) => {
    updates.push(update);
    return { types: new Set(), skipTransition() {}, ready: Promise.resolve(), finished: Promise.resolve() };
  } };
  navigate('chat', capture);
  assert.equal(selected, 'chat');
  assert.equal(page, 'agent');
  navigate('tide', capture);
  assert.equal(selected, 'tide');
  updates[1]();
  updates[0]();
  assert.equal(page, 'tide');
  assert.equal(scenes.at(-1), 'tide');

  const slow = Promise.withResolvers<void>();
  const loading = navigate('cyclone', capture, slow.promise);
  assert.equal(selected, 'cyclone');
  assert.equal(page, 'tide');
  assert.equal(updates.length, 2);
  await navigate('tide', capture);
  slow.resolve();
  await loading;
  assert.equal(updates.length, 2, 'reselecting the current page cancels a lazy route');
  assert.equal(page, 'tide');

  const loaded = Promise.withResolvers<void>();
  const final = navigate('tradewind', capture, loaded.promise);
  assert.equal(updates.length, 2);
  loaded.resolve();
  await final;
  assert.equal(updates.length, 3);
  updates[2]();
  assert.equal(page, 'tradewind');
  await navigate('cyclone', capture, Promise.reject(new Error('missing chunk')));
  assert.equal(selected, 'tradewind');
  assert.equal(page, 'tradewind');
  assert.equal(error, 'cyclone');
});
