import assert from 'node:assert/strict';
import test from 'node:test';
import { executeFrameworkGuideTool, executeLiveFrameworkGuideTool } from './framework-guide-tool.js';
import { teamToolDefs } from './team/tools.js';
import { buildVirtualToolDefs } from './virtual-tools.js';

const base = {
  mainAgent: true, dataDir: '.', agentId: 'agent-a', sessionId: 'session-a',
  args: { capability: 'team' },
};

test('工作指南可独立读取，实际工具定义仍要求当前开放', () => {
  const enabled = executeFrameworkGuideTool({ ...base, toolDefs: teamToolDefs() });
  assert.equal(enabled.ok, true);
  assert.match(enabled.result, /### Agent 团队/);

  const disabled = executeFrameworkGuideTool({ ...base, toolDefs: [] });
  assert.equal(disabled.ok, true);
  assert.match(disabled.result, /### Agent 团队/);
  assert.doesNotMatch(disabled.result, /参数 JSON Schema/);
  const tools = executeFrameworkGuideTool({ ...base, args: { capability: 'team', view: 'tools' }, toolDefs: [] });
  assert.equal(tools.ok, false);
  assert.match(tools.result, /该能力当前未开放/);
});

test('非主入口不能借框架指南取得能力协议', () => {
  assert.equal(executeFrameworkGuideTool({
    ...base, mainAgent: false, toolDefs: teamToolDefs(),
  }).ok, false);
});

test('分层能力指南先列操作，再仅展开请求的 action 字段', () => {
  const descriptor = { id: 'cyclone', title: '气旋', route: '持续协作', guidance: '由人类执行删除与重置。', actionGuide: true };
  const defs = ['list_collaboration_groups', 'start_collaboration_round'].map(name => ({
    name, description: `${name} 用途`, frameworkCapability: descriptor,
    parameters: { type: 'object', properties: { marker: { type: 'string' } } },
  }));
  const guide = executeFrameworkGuideTool({ ...base, args: { capability: 'cyclone' }, toolDefs: defs });
  assert.equal(guide.ok, true);
  assert.match(guide.result, /由人类执行删除与重置/);
  assert.doesNotMatch(guide.result, /marker|#### action:|list_collaboration_groups/);
  const index = executeFrameworkGuideTool({ ...base, args: { capability: 'cyclone', view: 'tools' }, toolDefs: defs });
  assert.equal(index.ok, true);
  assert.match(index.result, /list_collaboration_groups/);
  assert.doesNotMatch(index.result, /marker/);
  const detail = executeFrameworkGuideTool({ ...base, args: {
    capability: 'cyclone', action: 'start_collaboration_round',
  }, toolDefs: defs });
  assert.equal(detail.ok, true);
  assert.match(detail.result, /marker/);
  assert.doesNotMatch(detail.result, /#### action: list_collaboration_groups/);
  assert.equal(executeFrameworkGuideTool({ ...base, args: {
    capability: 'cyclone', action: 'delete_collaboration_group',
  }, toolDefs: defs }).ok, false);
});

test('二级读取只返回所选功能区，不带目录或字段，三级不能借公开目录越权', () => {
  const guideCatalog = ['convection', 'tradewind', 'cyclone', 'tide'].map(id => ({
    name: `${id}_action`, description: `${id} 操作`, parameters: { type: 'object', properties: { privateMarker: { type: 'string' } } },
    frameworkCapability: { id, title: id, route: `${id} 入口`, guidance: `${id} 独立指南正文` },
  }));
  for (const definition of guideCatalog) {
    const capability = definition.frameworkCapability.id;
    const guide = executeFrameworkGuideTool({ ...base, args: { capability }, guideCatalog, toolDefs: [] });
    assert.equal(guide.ok, true);
    assert.match(guide.result, new RegExp(`${capability} 独立指南正文`));
    assert.doesNotMatch(guide.result, /privateMarker|JSON Schema|#### action:/);
    for (const other of guideCatalog.filter(item => item !== definition)) {
      assert.ok(!guide.result.includes(other.frameworkCapability.guidance));
    }
    const denied = executeFrameworkGuideTool({ ...base, args: { capability, view: 'tools' }, guideCatalog, toolDefs: [] });
    assert.equal(denied.ok, false);
    assert.match(denied.result, /该能力当前未开放/);
  }
});

test('指南拒绝未知视图、冲突参数及未知功能区', () => {
  for (const args of [{ capability: 'team', view: 'unknown' },
    { capability: 'team', view: 'guide', action: 'team_start' }]) {
    const result = executeFrameworkGuideTool({ ...base, args, toolDefs: teamToolDefs() });
    assert.equal(result.ok, false);
    assert.match(result.result, /FRAMEWORK_GUIDE_INPUT_INVALID/);
  }
  const unknown = executeFrameworkGuideTool({ ...base, args: { capability: 'unknown' }, guideCatalog: [], toolDefs: [] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.result, /未找到该功能区/);
});

test('在线统筹的指南不泄露旧轮次中的区内工具定义', () => {
  const descriptor = { id: 'tradewind', title: '信风', route: '操作流程', guidance: '原区内指南' };
  const toolDefs = [{ name: 'stale_action', description: '旧操作', parameters: {}, frameworkCapability: descriptor }];
  const input = { ...base, toolDefs, withheldFeatures: ['tradewind'] };
  const guide = executeFrameworkGuideTool({ ...input, args: { capability: 'tradewind' } });
  assert.equal(guide.ok, true);
  assert.match(guide.result, /start_delegation/);
  assert.doesNotMatch(guide.result, /原区内指南/);
  const action = executeFrameworkGuideTool({ ...input, args: { capability: 'tradewind', action: 'stale_action' } });
  assert.equal(action.ok, false);
  assert.doesNotMatch(action.result, /stale_action|JSON Schema/);
});

test('季风气旋指南保留当前获授权的查询并收起旧命令', () => {
  const descriptor = { id: 'cyclone', title: '气旋', route: '操作工作室', guidance: '原区内指南', actionGuide: true };
  const tool = (name: string, field: string) => ({ name, description: name, frameworkCapability: descriptor,
    parameters: { type: 'object', properties: { [field]: { type: 'string' } } } });
  const read = tool('read_collaboration_structure', 'oldField');
  const staleWrite = tool('update_collaboration_structure', 'writeField');
  const input = { ...base, toolDefs: [read, staleWrite], observationOnlyFeatures: ['cyclone'],
    guideCatalog: [tool(read.name, 'workshopId'), tool('list_collaboration_workshops', 'publicField')] };
  const capability = 'cyclone';
  const guide = executeFrameworkGuideTool({ ...input, toolDefs: [], args: { capability } });
  assert.equal(guide.ok, true);
  assert.match(guide.result, /原生工具用于只读查询/);
  assert.match(guide.result, /access="inspect"/);
  assert.match(guide.result, /access="configure".*resourceId/);
  assert.match(guide.result, /未配置专属统筹模型时，沿用来源会话模型/);
  assert.match(guide.result, /确认不可达时，回退到来源会话模型并保留提醒/);
  assert.match(guide.result, /统筹可以调用获授权的气旋工具把任务交给工位或工作室主管/);
  assert.doesNotMatch(guide.result, /原区内指南|update_collaboration_structure/);

  const index = executeFrameworkGuideTool({ ...input, args: { capability, view: 'tools' } });
  assert.equal(index.ok, true);
  assert.match(index.result, /read_collaboration_structure/);
  assert.doesNotMatch(index.result, /update_collaboration_structure|list_collaboration_workshops/);
  const details = executeFrameworkGuideTool({ ...input, args: { capability, action: read.name } });
  assert.equal(details.ok, true);
  assert.match(details.result, /workshopId/);
  assert.doesNotMatch(details.result, /oldField/);
  for (const action of [staleWrite.name, 'list_collaboration_workshops']) {
    const denied = executeFrameworkGuideTool({ ...input, args: { capability, action } });
    assert.equal(denied.ok, false);
    assert.doesNotMatch(denied.result, /writeField|publicField|input JSON Schema/);
  }
});

test('季风信风指南仅展示授权查询及其公开会议参数', () => {
  const descriptor = { id: 'tradewind', title: '信风', route: '操作流程', guidance: '原区内指南' };
  const publicQueries = { name: 'read_workflow_meeting', description: '限量读取会议及获准的会长私聊。',
    frameworkCapability: descriptor, parameters: { type: 'object', properties: {
      scope: { enum: ['public', 'chair'], description: '旧范围提示' }, workflowId: { type: 'string' },
    } } };
  const write = { ...publicQueries, name: 'speak_workflow_meeting' };
  const input = { ...base, toolDefs: [publicQueries, write], observationOnlyFeatures: ['tradewind'],
    guideCatalog: [publicQueries] };
  const guide = executeFrameworkGuideTool({ ...input, args: { capability: 'tradewind' } });
  assert.equal(guide.ok, true);
  assert.match(guide.result, /tradewind.*start_delegation/);
  assert.match(guide.result, /会长私聊/);
  assert.match(guide.result, /仅搭建或修改配置、暂不跑流程 → 不传 `allowExecution`/);
  assert.match(guide.result, /人类明确要求启动运行.*传 `allowExecution=true`/);
  assert.match(guide.result, /人类明确表示“全权交给你盯着.*传 `allowAdminister=true`/);
  assert.match(guide.result, /未配置专属统筹模型时，沿用来源会话模型/);
  assert.match(guide.result, /专属模型确认不可达时，回退到来源会话模型/);
  assert.doesNotMatch(guide.result, /原区内指南|speak_workflow_meeting/);
  const read = executeFrameworkGuideTool({ ...input, args: { capability: 'tradewind', action: publicQueries.name } });
  assert.equal(read.ok, true);
  assert.match(read.result, /"scope":\{"enum":\["public"\]/);
  assert.match(read.result, /workflowId/);
  assert.doesNotMatch(read.result, /"chair"|旧范围提示|获准的会长私聊/);
  assert.deepEqual(publicQueries.parameters.properties.scope.enum, ['public', 'chair']);
  assert.equal(executeFrameworkGuideTool({ ...input, args: { capability: 'tradewind', action: write.name } }).ok, false);
});

test('季风主会话可在未开启功能区时检索并精读公开手册', async () => {
  const schema = buildVirtualToolDefs(false, { allowFrameworkStatus: true })
    .find(tool => tool.name === 'framework_guide')?.parameters;
  assert.deepEqual(schema?.required, []);
  assert.deepEqual(schema?.properties?.view.enum, ['guide', 'tools', 'manual']);
  assert.deepEqual(schema?.properties?.lang.enum, ['zh', 'en']);
  for (const field of ['query', 'doc', 'section']) assert.equal(schema?.properties?.[field].type, 'string');
  const input = { ...base, toolDefs: [], withheldFeatures: ['tradewind', 'cyclone'],
    observationOnlyFeatures: ['cyclone'], collaborationRole: 'monsoon' as const,
    signal: new AbortController().signal };
  const cases: Array<{ args: Record<string, string>; source: RegExp }> = [
    { args: { query: '信风中断后怎么继续' }, source: /docs\/modes\/tradewind\.md#看见执行与结果/ },
    { args: { doc: 'modes/tradewind.md', section: '看见执行与结果' }, source: /docs\/modes\/tradewind\.md#看见执行与结果/ },
    { args: { view: 'manual', doc: 'extend/skills.md', section: 'Tool Assembly', lang: 'en' },
      source: /docs\/en\/extend\/skills\.md#Tool Assembly/ },
  ];
  for (const { args, source } of cases) {
    const request = { ...input, args };
    const response = executeFrameworkGuideTool(request);
    assert.equal(response.ok, true, response.result);
    assert.match(response.result, source);
    assert.deepEqual(await executeLiveFrameworkGuideTool(request), response);
  }
});

test('手册参数冲突时两个指南入口均报告输入错误', async () => {
  const invalid: Array<Record<string, string>> = [
    { view: 'manual', capability: 'team', query: 'skills' },
    { view: 'manual', action: 'team_start', doc: 'extend/skills.md' },
    { query: 'skills', doc: 'extend/skills.md' }, { view: 'manual' }, { view: 'manual', query: '  ' },
    { view: 'guide', capability: 'team', query: 'skills' },
    { view: 'tools', capability: 'team', doc: 'extend/skills.md' },
    { action: 'team_start', capability: 'team', section: 'Overview' },
    { capability: 'team', lang: 'en' }, { query: 'skills', section: 'Overview' },
    { query: 'skills', lang: 'de' }, { view: 'tools' }, {},
  ];
  for (const args of invalid) {
    const request = { ...base, toolDefs: [], args, collaborationRole: 'monsoon' as const, signal: new AbortController().signal };
    const response = executeFrameworkGuideTool(request);
    assert.equal(response.ok, false, JSON.stringify(args));
    assert.match(response.result, /FRAMEWORK_GUIDE_INPUT_INVALID/);
    assert.deepEqual(await executeLiveFrameworkGuideTool(request), response);
  }
});

test('非主 Agent 和缺少会话身份的入口无法读取手册', async () => {
  for (const identity of [{ mainAgent: false }, { sessionId: undefined }]) {
    const request = { ...base, ...identity, args: { query: 'skills' }, toolDefs: [],
      collaborationRole: 'monsoon' as const, signal: new AbortController().signal };
    const response = executeFrameworkGuideTool(request);
    assert.equal(response.ok, false);
    assert.match(response.result, /当前入口未开放框架指南/);
    assert.deepEqual(await executeLiveFrameworkGuideTool(request), response);
  }
});
