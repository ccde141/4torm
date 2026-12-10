import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import ts from 'typescript';

test('工作流工具栏和动画内容在各视图下具有不同的同级身份', () => {
  const source = fs.readFileSync('src/tradewind/ui/pages/TradeWindPage.tsx', 'utf8');
  const parsed = ts.createSourceFile('TradeWindPage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const content = parsed.statements.find(statement => ts.isFunctionDeclaration(statement)
    && statement.name?.text === 'WorkspaceContent');
  assert.ok(content);
  // Evaluate the real composition without mounting its API-connected child components.
  const compiled = ts.transpileModule(content.getText(parsed), {
    compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const names = ['Toolbar', 'WorkspaceTabs', 'ValidationReport', 'WorkflowEditor',
    'WorkflowRuntimeView', 'RecordsPanel', 'ProfilePanel'];
  const compose = new Function('React', ...names, `${compiled}\nreturn WorkspaceContent;`)(React, ...names);
  for (const workflowId of ['wf-a', 'wf-b', 'content:wf-a']) {
    for (const tab of ['design', 'run', 'records']) {
      const tree = compose({ model: { store: { workflowId, nodes: [], revisionState: {} }, execution: {},
        sync: {}, commands: {}, nav: { tab }, runView: {}, viewports: { current: new Map() } } });
      const keys = tree.props.children.filter(React.isValidElement)
        .map((element: React.ReactElement) => element.key).filter((key: string | null) => key !== null);
      assert.equal(new Set(keys).size, keys.length, `${workflowId} / ${tab} 存在重复同级 key`);
    }
  }
});
