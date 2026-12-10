import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

test('repository README defaults to English and keeps Chinese one click away', async () => {
  const [readme, chineseReadme] = await Promise.all([
    fs.readFile(new URL('../README.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../README.zh-CN.md', import.meta.url), 'utf8'),
  ]);

  assert.match(readme, /^## Five Workspaces$/m);
  assert.match(readme, /href="\.\/README\.zh-CN\.md">简体中文<\/a>/);
  assert.match(chineseReadme, /^## 五个功能区$/m);
  assert.match(chineseReadme, /href="\.\/README\.md">English<\/a>/);
});

test('normal install and desktop development prepare the documentation site', async () => {
  const packageJson = JSON.parse(await fs.readFile(
    new URL('../package.json', import.meta.url),
    'utf8',
  )) as { scripts?: Record<string, string> };

  assert.equal(packageJson.scripts?.postinstall, 'npm run docs:build');
  assert.equal(packageJson.scripts?.['preelectron:dev'], 'npm run docs:build');
});

test('desktop development starts without automatically opening DevTools', async () => {
  const electronMain = await fs.readFile(
    new URL('../electron/main.cjs', import.meta.url),
    'utf8',
  );

  assert.match(electronMain, /process\.env\.ELECTRON_OPEN_DEVTOOLS === '1'/);
  assert.doesNotMatch(electronMain, /if \(isDev\) mainWindow\.webContents\.openDevTools/);
});

test('build configuration stays compatible with current npm and VitePress', async () => {
  const [packageText, npmrc] = await Promise.all([
    fs.readFile(new URL('../package.json', import.meta.url), 'utf8'),
    fs.readFile(new URL('../.npmrc', import.meta.url), 'utf8'),
  ]);
  const packageJson = JSON.parse(packageText) as {
    devDependencies?: Record<string, string>;
  };

  assert.match(packageJson.devDependencies?.vite ?? '', /^\^8\.1\./);
  assert.doesNotMatch(npmrc, /electron[_-]mirror/i);
});

test('documentation theme mounts one low-power ASCII background', async () => {
  const [theme, field, config, styles] = await Promise.all([
    fs.readFile(new URL('../docs/.vitepress/theme/index.ts', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/theme/AsciiBreathingField.vue', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/config.ts', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/theme/custom.css', import.meta.url), 'utf8'),
  ]);

  assert.match(theme, /AsciiBreathingField/);
  assert.match(field, /prefers-reduced-motion/);
  assert.match(field, /visibilitychange/);
  assert.match(field, /requestAnimationFrame/);
  assert.match(field, /Math\.min\(window\.devicePixelRatio \|\| 1, 1\.5\)/);
  assert.match(field, /const homeThreshold = 0\.22/);
  assert.match(field, /const homeMaximumAlpha = 0\.5/);
  assert.match(field, /const pageThreshold = 0\.22/);
  assert.match(field, /const pageMaximumAlpha = 0\.46/);
  assert.match(field, /const phaseSpeed = 0\.48/);
  assert.match(field, /currentPhase = \(\(timestamp - startedAt\) \/ 1000\) \* phaseSpeed/);
  assert.match(field, /startedAt = performance\.now\(\) - \(currentPhase \/ phaseSpeed\) \* 1000/);
  assert.match(field, /function gridValue\(/);
  assert.match(field, /Math\.imul/);
  assert.match(field, /function valueNoise\(/);
  assert.match(field, /function warpedField\(/);
  assert.match(field, /const time = phase \* 0\.55/);
  assert.match(field, /const warpX = valueNoise/);
  assert.match(field, /const warpY = valueNoise/);
  assert.match(field, /combined \* 1\.08 \+ 0\.02/);
  assert.doesNotMatch(field, /Math\.hypot\(column - columns/);
  assert.doesNotMatch(field, /Math\.sin\(distance \* 0\.16/);
  assert.match(field, /frontmatter\.value\.layout === 'home'/);
  assert.match(field, /--ascii-field-color/);
  assert.match(styles, /--ascii-field-color: #0057d9/);
  assert.match(styles, /--ascii-field-color: #96d8ff/);
  assert.match(styles, /\.ascii-breathing-field \{[\s\S]*?opacity: 0\.8;/);
  assert.doesNotMatch(config, /本地部署/);
});

test('public introduction entry points use the current page name', async () => {
  const files = [
    '../README.md',
    '../docs/index.md',
    '../docs/.vitepress/config.ts',
    '../docs/guide/introduction.md',
  ];
  const docs = await Promise.all(files.map(async file => ({
    file,
    text: await fs.readFile(new URL(file, import.meta.url), 'utf8'),
  })));

  for (const { file, text } of docs) {
    assert.doesNotMatch(text, /设计哲学/, file);
  }
});

test('personal labels and skin media stay local except the reviewed default texture', async () => {
  const gitignore = await fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8');

  assert.match(gitignore, /^data\/labels\.json$/m);
  assert.match(gitignore, /^data\/skin-textures\/\*$/m);
  assert.match(gitignore, /^!data\/skin-textures\/custom-1780312588120\.png$/m);
  assert.match(gitignore, /^data\/skin-videos\/$/m);
});

test('user-created tools and skills stay local while built-ins remain versioned', async () => {
  const gitignore = await fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8');

  assert.match(gitignore, /^data\/tools\/executors\/\*$/m);
  assert.match(gitignore, /^!data\/tools\/executors\/read_file\.js$/m);
  assert.match(gitignore, /^!data\/tools\/executors\/run_command\.js$/m);
  assert.match(gitignore, /^data\/skills\/\*$/m);
  assert.match(gitignore, /^!data\/skills\/browser\/$/m);
  assert.doesNotMatch(gitignore, /data\/skills\/web-search/);
});

test('browser is a versioned skill with one runtime-backed tool entry', async () => {
  const [gitignore, toolsText] = await Promise.all([
    fs.readFile(new URL('../.gitignore', import.meta.url), 'utf8'),
    fs.readFile(new URL('../data/skills/browser/tools.json', import.meta.url), 'utf8'),
  ]);
  const tools = JSON.parse(toolsText) as Array<{ name?: string; executorType?: string }>;

  assert.match(gitignore, /^!data\/skills\/browser\/$/m);
  assert.match(gitignore, /^!data\/skills\/browser\/\*\*$/m);
  assert.deepEqual(tools.map(tool => tool.name), ['browser']);
  assert.equal(tools[0]?.executorType, 'builtin');
});

test('desktop documentation describes the browser surface users can access', async () => {
  const desktop = await fs.readFile(
    new URL('../docs/architecture/desktop.md', import.meta.url),
    'utf8',
  );

  assert.match(desktop, /季风会话和气旋普通工位私聊/);
  assert.match(desktop, /任务板打开视窗/);
  assert.doesNotMatch(desktop, /Computer Capability|Application UI Capability|plugin loader/);
});

test('system status definitions do not depend on the obsolete data file', async () => {
  const statusStore = await fs.readFile(
    new URL('../src/store/statuses.ts', import.meta.url),
    'utf8',
  );

  assert.match(statusStore, /SYSTEM_STATUSES/);
  assert.doesNotMatch(statusStore, /statuses\.json/);
  await assert.rejects(fs.access(new URL('../data/statuses.json', import.meta.url)));
});

test('data layout documents current owners, persistence, and backup boundaries', async () => {
  const layout = await fs.readFile(
    new URL('../docs/architecture/data-layout.md', import.meta.url),
    'utf8',
  );

  assert.match(layout, /Agent 还可以使用项目外部的工作区/);
  assert.match(layout, /agents\/.*memory\/.*index\.md/s);
  assert.match(layout, /taskboard\.json/);
  assert.match(layout, /dispatches\/.*dispatchId/s);
  assert.match(layout, /## 备份与迁移/);
  assert.doesNotMatch(layout, /## Git 跟踪边界/);
  assert.doesNotMatch(layout, /## 写入与恢复/);
  assert.doesNotMatch(layout, /## 不写入文件的状态/);
  assert.doesNotMatch(layout, /好处是|代价是|删库/);
});

test('introduction stays focused on observable framework capabilities', async () => {
  const [introduction, config] = await Promise.all([
    fs.readFile(new URL('../docs/guide/introduction.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/config.ts', import.meta.url), 'utf8'),
  ]);

  assert.match(introduction, /^# 介绍$/m);
  assert.match(introduction, /Agent 接力，并设置人工检查点/);
  assert.doesNotMatch(introduction, /设计哲学|平台定位|框架特点|一次性会议/);
  assert.doesNotMatch(config, /介绍与设计哲学/);
});

test('project introduction does not use local deployment as positioning', async () => {
  const files = [
    '../README.md',
    '../docs/index.md',
    '../docs/guide/introduction.md',
  ];
  const docs = await Promise.all(files.map(async file => ({
    file,
    text: await fs.readFile(new URL(file, import.meta.url), 'utf8'),
  })));

  for (const { file, text } of docs) {
    assert.doesNotMatch(text, /本地部署/, file);
  }
});

test('public docs omit internal collaboration engine relationships', async () => {
  const files = [
    '../README.md',
    '../docs/guide/concepts.md',
    '../docs/guide/getting-started.md',
    '../docs/architecture/overview.md',
    '../docs/extend/skills.md',
  ];
  const docs = await Promise.all(files.map(async file => ({
    file,
    text: await fs.readFile(new URL(file, import.meta.url), 'utf8'),
  })));

  for (const { file, text } of docs) {
    assert.doesNotMatch(text, /共享 ReAct|ReAct 引擎|SessionRunner \+ ReAct/, file);
    assert.doesNotMatch(text, /季风是基础|所有模式.*复用.*SessionRunner/, file);
    assert.doesNotMatch(text, /所有协作模式共用同一套 `use_skill` 执行器/, file);
  }
});

const publicDocs = [
  '../README.md',
  '../docs/architecture/overview.md',
  '../docs/architecture/security.md',
  '../docs/modes/tide.md',
];

test('README keeps installation instructions while quick start begins inside the app', async () => {
  const [readme, readmeZh, quickStart, quickStartEn] = await Promise.all([
    '../README.md', '../README.zh-CN.md',
    '../docs/guide/getting-started.md', '../docs/en/guide/getting-started.md',
  ].map(file => fs.readFile(new URL(file, import.meta.url), 'utf8')));
  for (const readmeText of [readme, readmeZh]) {
    assert.match(readmeText, /npm --prefix server install/);
    assert.match(readmeText, /npm run electron:prod/);
    assert.match(readmeText, /https:\/\/localhost:3001/);
  }
  assert.match(quickStart, /打开 4torm 后[\s\S]*提供商[\s\S]*创建 Agent[\s\S]*季风/);
  assert.match(quickStartEn, /Open 4torm[\s\S]*Provider[\s\S]*Create an Agent[\s\S]*Monsoon/i);
  for (const page of [quickStart, quickStartEn]) {
    assert.doesNotMatch(page, /git clone|npm --prefix server install|npm run (?:dev|build|electron:prod)/);
  }
});

test('公开文档不再描述已经移除的 Agent 全局串行机制', async () => {
  const contents = await Promise.all(publicDocs.map(async file => ({
    file,
    text: await fs.readFile(new URL(file, import.meta.url), 'utf8'),
  })));

  for (const { file, text } of contents) {
    assert.doesNotMatch(text, /agent-queue|Agent 互斥锁|按-Agent 串行队列|互斥锁排队/, file);
    assert.doesNotMatch(text, /保证多实例场景数据一致/, file);
  }
});

test('潮汐开篇说明真实的配置来源与调度边界', async () => {
  const tide = await fs.readFile(
    new URL('../docs/modes/tide.md', import.meta.url),
    'utf8',
  );

  assert.match(tide, /使用该 Agent 当时在控制台中的模型、工具、技能和执行权限/);
  assert.match(tide, /4torm 后端关闭时，潮汐不会在后台执行/);
  assert.match(tide, /仅关闭连接独立后端的客户端，不会停止调度/);
});

test('潮汐创建说明明确保留轮数与首次触发语义', async () => {
  const tide = await fs.readFile(
    new URL('../docs/modes/tide.md', import.meta.url),
    'utf8',
  );

  assert.match(tide, /达到该轮数后归档较早的一半/);
  assert.match(tide, /创建动作本身不会立即运行任务/);
});

test('潮汐推送目标说明工具过程的真实保存边界', async () => {
  const tide = await fs.readFile(
    new URL('../docs/modes/tide.md', import.meta.url),
    'utf8',
  );

  assert.match(tide, /工具调用过程不会出现在该季风会话中/);
  assert.match(tide, /保存在对应的潮汐运行记录里/);
});

test('气旋文档说明协作关系、会议设置与成员边界', async () => {
  const cyclone = await fs.readFile(
    new URL('../docs/modes/cyclone.md', import.meta.url),
    'utf8',
  );

  assert.match(cyclone, /协作结构.*谁能主动联络谁/s);
  assert.match(cyclone, /群聊右上角的「会议设置」/);
  assert.match(cyclone, /「请离会议」只会让工位离开当前群聊/);
  assert.match(cyclone, /完整私聊带进会议/);
});

test('信风文档区分流转方式、运行方式与信封交接', async () => {
  const tradewind = await fs.readFile(
    new URL('../docs/modes/tradewind.md', import.meta.url),
    'utf8',
  );

  assert.match(tradewind, /信封.*并非把上一个节点的完整对话搬过去/);
  assert.match(tradewind, /会议室结束后.*会议助理整理纪要/s);
  assert.match(tradewind, /严格依赖.*等这些分支的信封都到达/s);
  assert.match(tradewind, /条件交接.*选择一个交接/s);
  assert.match(tradewind, /一次处理一封信封/);
  assert.match(tradewind, /交互运行/);
  assert.match(tradewind, /无人值守.*不能包含会议室或暂停点/s);
  assert.match(tradewind, /不同工作流可以同时执行/);
});

test('核心概念只描述两档文件工具权限及真实边界', async () => {
  const concepts = await fs.readFile(
    new URL('../docs/guide/concepts.md', import.meta.url),
    'utf8',
  );

  assert.match(concepts, /项目级/);
  assert.match(concepts, /无限制/);
  assert.match(concepts, /当前工作区/);
  assert.match(concepts, /只约束内置文件工具/);
  assert.doesNotMatch(concepts, /`strict`|`relaxed`|分三档/);
});

test('安全章节说明跨功能区自动校验及工具边界', async () => {
  const security = await fs.readFile(
    new URL('../docs/architecture/security.md', import.meta.url),
    'utf8',
  );

  assert.match(security, /所有功能区调用框架内置文件工具时自动生效/);
  assert.match(security, /工作区可以位于 4torm 目录之外/);
  assert.match(security, /Agent 记忆、会话内容以及各功能区的工作区文件不属于这类限制/);
  assert.match(security, /MCP 工具和自定义执行器.*不自动继承文件路径守卫/);
  assert.doesNotMatch(security, /`strict`|`relaxed`|沙箱级别/);
});

test('Agent 管理说明执行权限作用于内置文件工具', async () => {
  const agents = await fs.readFile(
    new URL('../docs/guide/agents.md', import.meta.url),
    'utf8',
  );

  assert.match(agents, /执行权限.*项目级.*无限制/s);
  assert.match(agents, /约束内置文件工具的路径范围/);
  assert.match(agents, /安全与隔离/);
});

test('功能区说明工作区及执行配置', async () => {
  const files = {
    chat: '../docs/modes/chat.md',
    convection: '../docs/modes/convection.md',
    cyclone: '../docs/modes/cyclone.md',
    tradewind: '../docs/modes/tradewind.md',
    tide: '../docs/modes/tide.md',
  } as const;
  const docs = Object.fromEntries(await Promise.all(
    Object.entries(files).map(async ([name, file]) => [
      name,
      await fs.readFile(new URL(file, import.meta.url), 'utf8'),
    ]),
  ));

  assert.match(docs.chat, /默认工作区/);
  assert.match(docs.convection, /会议室的共同工作区协作/);
  assert.match(docs.cyclone, /工作室共享文件/);
  assert.match(docs.tradewind, /工作流的共享文件/);
  assert.match(docs.tide, /当时在控制台中的模型、工具、技能和执行权限/);
});

test('扩展文档区分内置文件守卫、自定义执行器与 MCP', async () => {
  const [tools, mcp] = await Promise.all([
    fs.readFile(new URL('../docs/extend/tools.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/extend/mcp.md', import.meta.url), 'utf8'),
  ]);

  assert.match(tools, /sandboxLevel: 'project' \| 'unrestricted'/);
  assert.match(tools, /内置文件工具.*自动执行路径校验/);
  assert.match(tools, /自定义执行器.*需要主动调用.*resolvePath/s);
  assert.doesNotMatch(tools, /`strict`|`relaxed`|旧数据兼容字段，目前不会改变/);
  assert.match(mcp, /本地工具的工作区边界不会自动作用于 MCP Server/);
});

test('README 保持精简，权限边界只在架构文档中展开', async () => {
  const files = [
    '../README.md',
    '../README.zh-CN.md',
    '../docs/architecture/data-layout.md',
    '../docs/architecture/security.md',
  ];
  const docs = await Promise.all(files.map(async file => ({
    file,
    text: await fs.readFile(new URL(file, import.meta.url), 'utf8'),
  })));

  for (const { file, text } of docs) {
    assert.doesNotMatch(text, /`strict`|`relaxed`|三级权限|三档/, file);
  }
  assert.doesNotMatch(docs[0].text, /## Data and Permissions|\*\*Project\*\*.*\*\*Unrestricted\*\*/s);
  assert.doesNotMatch(docs[1].text, /## 数据与权限|项目级.*无限制/s);
  assert.match(docs[2].text, /执行权限配置/);
  assert.match(docs[3].text, /项目级.*无限制/s);
});

test('public docs exclude temporary implementation snapshots and use canonical feature names', async () => {
  await assert.rejects(
    fs.access(new URL('../docs/architecture/behavior-freeze.md', import.meta.url)),
    { code: 'ENOENT' },
  );

  const [overview, config, home, readme] = await Promise.all([
    fs.readFile(new URL('../docs/architecture/overview.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/config.ts', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/index.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../README.md', import.meta.url), 'utf8'),
  ]);
  assert.doesNotMatch(overview, /behavior-freeze|行为冻结/);
  for (const label of ['季风 · 智能体对话', '对流 · 多方会议室', '气旋 · 团队协作室', '信风 · 工作流编排', '潮汐 · 自动化任务']) {
    assert.ok(config.includes(label), label);
  }
  assert.doesNotMatch(home, /^## 一批人，五种协作方式$/m);
  assert.doesNotMatch(readme, /^## (?:多 Agent 协作|可视化工作流)$/m);
});

test('source comments no longer cite missing planning documents or completed phases', async () => {
  const files = [
    '../src/cyclone/ui/pages/CyclonePage.tsx',
    '../server/src/routes/cyclone.ts',
    '../server/src/engine/cyclone/types.ts',
    '../server/src/engine/cyclone/room-runner.ts',
    '../src/tradewind/types/envelope.ts',
    '../src/tradewind/types/context.ts',
    '../src/tradewind/types/archive.ts',
    '../src/tradewind/types/events.ts',
    '../server/src/engine/tradewind/foundation/archive-paths.ts',
    '../server/src/engine/tradewind/foundation/envelope-router.ts',
    '../server/src/engine/tradewind/foundation/event-bus.ts',
    '../server/src/engine/tradewind/foundation/types/envelope.ts',
    '../server/src/engine/tradewind/foundation/types/context.ts',
    '../server/src/engine/tradewind/foundation/types/archive.ts',
    '../server/src/engine/tradewind/foundation/types/events.ts',
  ];
  const contents = await Promise.all(files.map(file => fs.readFile(new URL(file, import.meta.url), 'utf8')));
  for (const content of contents) {
    assert.doesNotMatch(content, /workflow-design-v2\.0|tradewind-build-guide|Phase \d/i);
  }
});

test('中英文模型提供商文档只说明用户可操作的配置与能力检测', async () => {
  const [providers, providersEn, gettingStarted, gettingStartedEn, config] = await Promise.all([
    fs.readFile(new URL('../docs/guide/providers.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/guide/providers.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/guide/getting-started.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/guide/getting-started.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/config.ts', import.meta.url), 'utf8'),
  ]);

  for (const document of [providers, providersEn]) {
    for (const provider of ['OpenAI Compatible', 'DeepSeek', 'Kimi', 'Alibaba Cloud Model Studio', 'Zhipu AI', 'MiniMax', 'LM Studio', 'llama.cpp', 'Ollama', 'vLLM']) {
      assert.ok(document.includes(provider), provider);
    }
    assert.doesNotMatch(document, /## 自定义请求头|## Custom Headers|x-api-key/i);
    assert.doesNotMatch(document, /native-confirmed|text-required|JSON 工具信封/);
    assert.doesNotMatch(document, /自动化契约|付费验收|automated contracts|paid live API/i);
    assert.doesNotMatch(document, /默认地址|Default URL|https?:\/\/(?:api|localhost|127\.0\.0\.1)/i);
  }
  assert.match(providers, /选择与你实际使用的模型服务相符的提供商类型/);
  assert.match(providers, /OpenAI Compatible.*MiniMax.*LM Studio.*vLLM/s);
  assert.match(providersEn, /provider type.*matches the model service/is);
  assert.match(providersEn, /presets include.*MiniMax.*LM Studio.*vLLM/is);
  assert.match(providers, /图片输入.*检测/s);
  assert.match(providersEn, /image input.*test/is);
  assert.match(gettingStarted, /\[模型提供商\]\(\.\/providers\)/);
  assert.match(gettingStarted, /选择与实际服务一致的提供商类型/);
  assert.match(gettingStartedEn, /choose the provider type that matches the service/i);
  assert.doesNotMatch(gettingStarted, /one-api|LiteLLM/);
  assert.match(config, /模型提供商.*\/guide\/providers/);
});

test('中英文故障排查区分外层状态、上游原因与处理入口', async () => {
  const [troubleshooting, troubleshootingEn, config] = await Promise.all([
    fs.readFile(new URL('../docs/guide/troubleshooting.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/guide/troubleshooting.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/.vitepress/config.ts', import.meta.url), 'utf8'),
  ]);

  for (const code of ['400', '401', '403', '404', '409', '413', '415', '429', '500', '502', '503', '504']) {
    assert.ok(troubleshooting.includes(`\`${code}\``), code);
    assert.ok(troubleshootingEn.includes(`\`${code}\``), code);
  }
  assert.match(troubleshooting, /显示 `502`.*上游 `HTTP 503`/s);
  assert.match(troubleshootingEn, /show `502`.*upstream service returned `HTTP 503`/is);
  assert.doesNotMatch(troubleshooting, /LM Studio 报|请求超过上下文上限|图片发送失败|npm run docs:build/);
  assert.doesNotMatch(troubleshootingEn, /LM Studio Reports|Request Exceeds the Context Window|Image Sending Fails|npm run docs:build/);
  assert.match(config, /故障排查.*\/guide\/troubleshooting/);
});

test('Agent 管理区分控制台工具与功能区系统能力', async () => {
  const [agents, agentsEn, chat] = await Promise.all([
    fs.readFile(new URL('../docs/guide/agents.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/guide/agents.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/modes/chat.md', import.meta.url), 'utf8'),
  ]);

  assert.match(agents, /框架协作能力/);
  assert.match(agents, /可调用的操作由你的选择决定/);
  assert.match(chat, /当前会话创建 Agent 团队/);
  assert.doesNotMatch(agents, /SubAgent|`delegate`/);
  assert.match(agentsEn, /framework collaboration/i);
});

test('季风文档以工作队描述协作且不再暴露 delegate', async () => {
  const [chat, chatEn, index, indexEn] = await Promise.all([
    fs.readFile(new URL('../docs/modes/chat.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/modes/chat.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/index.md', import.meta.url), 'utf8'),
    fs.readFile(new URL('../docs/en/index.md', import.meta.url), 'utf8'),
  ]);

  assert.match(chat, /Agent 团队/);
  assert.match(chat, /主 Agent 负责协调/);
  assert.doesNotMatch(chat, /`delegate`|SubAgent/);
  assert.match(chatEn, /agent team in the current conversation/i);
  assert.match(chatEn, /main agent coordinates/i);
  assert.doesNotMatch(chatEn, /`delegate`|SubAgent/i);
  assert.match(index, /Agent 团队/);
  assert.match(indexEn, /organize an agent team/i);
});

test('季风文档说明图片输入、保存方式与模型要求', async () => {
  const chat = await fs.readFile(
    new URL('../docs/modes/chat.md', import.meta.url),
    'utf8',
  );

  assert.match(chat, /附件按钮选择图片.*粘贴.*拖入/s);
  assert.match(chat, /单条消息最多附带 16 张图片/);
  assert.match(chat, /每张不超过 8 MB/);
  assert.match(chat, /PNG、JPEG、WebP 和 GIF/);
  assert.match(chat, /图片保存在当前会话/);
  assert.match(chat, /模型.*支持图片输入/);
});

test('数据目录列出季风会话图片附件', async () => {
  const dataLayout = await fs.readFile(
    new URL('../docs/architecture/data-layout.md', import.meta.url),
    'utf8',
  );

  assert.match(dataLayout, /\{sessionId\}\.attachments\//);
  assert.match(dataLayout, /季风会话中发送的图片附件/);
});
