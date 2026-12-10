<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/public/images/readme/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/public/images/readme/banner-light.svg" />
    <img src="./docs/public/images/readme/banner-dark.svg" alt="4torm — 多 Agent 协作工作台" width="100%" />
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" />
  <img src="https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react" alt="React 19" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify" alt="Fastify 5" />
</p>

<p align="center">
  <a href="#同一批-agent跨任务形态复用与统合">跨形态复用</a> ·
  <a href="#五个功能区">五个功能区</a> ·
  <a href="#界面一览">界面一览</a> ·
  <a href="#工具技能与-mcp">工具与 MCP</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#文档">文档</a> ·
  <a href="./README.md">English</a>
</p>

**4torm** 是一个自托管的多 Agent 协作工作台。与按单次对话或单条流程临时拼装角色的方式不同，4torm 把 **Agent 本身**作为独立、长期存在的基本单位——同一批 Agent 随时在对话、会议、工作室、工作流与定时任务之间流转。

- **长期存在的数字员工**：每个 Agent 保有独立的模型、工作风格、提示词、工具、技能、工作区与长期记忆。
- **一套团队，五种工作场所**：从季风交代目标即可自主拉起团队分工或跨功能区委托，随时介入、全程留痕。
- **云端与本地模型开箱即用**：内置通用 OpenAI 兼容接口，DeepSeek、Kimi、阿里云百炼、智谱 AI、MiniMax 等云端预设，以及 Ollama、llama.cpp、LM Studio、vLLM 等本地推理服务预设；支持中文与英文界面切换，桌面端（Electron）与浏览器共用同一套体验。

<p align="center">
  <img src="./docs/public/images/guide/console.webp" alt="Agent 控制台" width="100%" />
</p>

## 同一批 Agent，跨任务形态复用与统合

一个 Agent 不绑定在某条对话或某张画布里，它可以同时参与**任意任务形态**，并按具体任务的需要被统合调度——简单需求在季风直接处理，复杂目标按开放能力组合对流、气旋、信风或潮汐，各功能区独立留痕、结果统一回收。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/public/images/readme/reuse-zh-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/public/images/readme/reuse-zh-light.svg" />
    <img src="./docs/public/images/readme/reuse-zh-dark.svg" alt="同一批 Agent 跨任务形态复用与统合" width="100%" />
  </picture>
</p>

## 五个功能区

| 功能区 | 管理对象 | 适合处理 |
| --- | --- | --- |
| **季风** | 对话 | 与单个 Agent 持续交流、随时插话校准，在当前会话拉起 Agent 团队或跨区委托推进 |
| **对流** | 会议室 | 让多个 Agent 按序展开单轮或多轮讨论，由侧栏会议助理同步看场并提供私聊建议 |
| **气旋** | 工作室 | 在协作图上组织固定工位与联络关系，持续沉淀工位记忆，支持私聊、群聊、公告板与派单协同 |
| **信风** | 工作流 | 编排严格依赖或条件交接路线，穿插人工暂停点与节点会议，按依赖汇合或按结果返工流转 |
| **潮汐** | 自动化任务 | 按间隔或每日时刻唤醒既有 Agent，在独立滚动会话或指定季风会话中持续巡检与汇报 |

> 五个功能区使用的是同一批 Agent。在季风中交代目标后，Agent 可以按你开放的协作能力，自主创建会议或工作室、搭建并启动工作流、安排定时任务，并通过顶部「协作概况」统一跟进结果；你也可以随时进入对应功能区查看过程或亲自介入。

<!-- 推送到 GitHub 后，可将 readme-overview.mp4 拖入 GitHub Issue 获取 user-attachments 视频链接贴在此处 -->

## 界面一览

<table>
  <tr>
    <td width="50%">
      <img src="./docs/public/images/cyclone/workbench.webp" alt="气旋工作室工作台" width="100%" /><br />
      <strong>气旋 · 工作室工作台</strong><br />
      <sub>固定工位、独立记忆与跨工位派工 · <a href="./docs/modes/cyclone.md">查看指南 →</a></sub>
    </td>
    <td width="50%">
      <img src="./docs/public/images/tradewind/canvas.webp" alt="信风条件交接工作流画布" width="100%" /><br />
      <strong>信风 · 条件交接编排画布</strong><br />
      <sub>严格依赖或条件返工路线，支持人工暂停点 · <a href="./docs/modes/tradewind.md">查看指南 →</a></sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/public/images/tradewind/archive-envelopes.webp" alt="信风信封交接审计" width="100%" /><br />
      <strong>信风 · 完整信封交接审计</strong><br />
      <sub>按次留存节点上下文、信封收发与交付结果 · <a href="./docs/modes/tradewind.md">查看指南 →</a></sub>
    </td>
    <td width="50%">
      <img src="./docs/public/images/tide/task.webp" alt="潮汐定时巡检与简报" width="100%" /><br />
      <strong>潮汐 · 定时巡检与简报</strong><br />
      <sub>按间隔或每日时刻唤醒既有 Agent 自动汇报 · <a href="./docs/modes/tide.md">查看指南 →</a></sub>
    </td>
  </tr>
</table>

## 工具、技能与 MCP

4torm 以三层能力基座扩展所有功能区中的 Agent：

- **工具**：为 Agent 提供文件读写、命令执行、网页与图片读取等可执行操作。
- **技能**：通过 `SKILL.md` 沉淀可复用的领域知识与工作方法，按需加载，不长期占用上下文。
- **MCP**：通过 stdio、Streamable HTTP 和 SSE 接入外部工具服务。

新建 Agent 默认启用内置工具和已安装的 `browser` 技能，其余技能、自定义工具和 MCP 工具按需选择。季风和气旋工位中的 Agent 也可以按要求创建工具或技能。注册工具需经人工确认，完成的技能目录会出现在配置页供选择。

<details>
  <summary>展开查看「工具目录 / 技能管理 / MCP Server」界面截图</summary>
  <br />
  <table>
    <tr>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/tools.webp" alt="工具目录" width="100%" /><br />
        <sub><a href="./docs/extend/tools.md">工具目录</a></sub>
      </td>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/skills.webp" alt="技能管理" width="100%" /><br />
        <sub><a href="./docs/extend/skills.md">技能管理</a></sub>
      </td>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/mcp.webp" alt="MCP Server 管理" width="100%" /><br />
        <sub><a href="./docs/extend/mcp.md">MCP Server</a></sub>
      </td>
    </tr>
  </table>
</details>

## 快速开始

### 环境要求

- Node.js 22.13+（22.x）或 24+（Windows CI 使用 24.14.0）
- npm 9+

### 安装依赖

```bash
git clone https://github.com/ccde141/4torm.git
cd 4torm
npm install
npm --prefix server install
```

Windows PowerShell 如禁止执行 `npm.ps1`，可将命令中的 `npm` 改为 `npm.cmd`。

需要用 `webfetch_advanced` 读取动态网页时，在后端机器的仓库根目录执行 `npx playwright install chromium`。普通对话和静态网页抓取无需此下载。

### 启动

浏览器开发模式：

```bash
npm run dev
```

打开 <http://localhost:5173>。

桌面开发模式：

```bash
npm run electron:dev
```

生产构建与运行：

```bash
npm run build
npm run start:prod
```

打开 <https://localhost:3001>。构建完成后，也可以运行 `npm run electron:prod` 打开桌面窗口。

### 首次使用

1. 在侧栏「配置 → 模型」中选择与实际服务一致的提供商类型，填写地址与密钥并启用模型。
2. 进入「控制台」创建 Agent，配置默认模型、工作风格、提示词、工具和技能。
3. 打开「季风」开始对话，或进入其他功能区组织协作。

## 文档

应用启动后，可以从顶部的「使用文档」按钮直接打开完整中英文文档站。

| 内容 | 文档 |
| --- | --- |
| 首次配置与排障 | [介绍](./docs/guide/introduction.md) · [快速开始](./docs/guide/getting-started.md) · [模型提供商](./docs/guide/providers.md) · [故障排查](./docs/guide/troubleshooting.md) |
| Agent、记忆与概念 | [控制台与 Agent 管理](./docs/guide/agents.md) · [记忆与召回](./docs/guide/memory.md) · [核心概念](./docs/guide/concepts.md) |
| 五种功能区 | [季风](./docs/modes/chat.md) · [对流](./docs/modes/convection.md) · [气旋](./docs/modes/cyclone.md) · [信风](./docs/modes/tradewind.md) · [潮汐](./docs/modes/tide.md) |
| 扩展能力 | [工具](./docs/extend/tools.md) · [技能](./docs/extend/skills.md) · [MCP](./docs/extend/mcp.md) |
| 架构与桌面端 | [总体架构](./docs/architecture/overview.md) · [数据目录](./docs/architecture/data-layout.md) · [安全与隔离](./docs/architecture/security.md) · [桌面化 · Electron](./docs/architecture/desktop.md) |

单独预览文档站：

```bash
npm run docs:dev
```

打开 <http://localhost:5174>。

## 技术栈

- React 19、TypeScript、Vite
- Fastify 5
- Electron
- XY Flow
- Server-Sent Events
- Model Context Protocol

## 许可证

[MIT](./LICENSE) © Ccde141

## 链接

- [GitHub Issues](https://github.com/ccde141/4torm/issues)
- [Bilibili](https://space.bilibili.com/406091025)
