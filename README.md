<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/public/images/readme/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/public/images/readme/banner-light.svg" />
    <img src="./docs/public/images/readme/banner-dark.svg" alt="4torm — Multi-Agent Collaboration Workbench" width="100%" />
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" />
  <img src="https://img.shields.io/badge/TypeScript-007ACC?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react" alt="React 19" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify" alt="Fastify 5" />
</p>

<p align="center">
  <a href="#same-agents-reused-and-unified-across-task-forms">Reuse &amp; Unify</a> ·
  <a href="#five-workspaces">Five Workspaces</a> ·
  <a href="#interface-highlights">Highlights</a> ·
  <a href="#tools-skills-and-mcp">Tools &amp; MCP</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

**4torm** is a self-hosted multi-agent collaboration workbench. Instead of assembling throwaway roles inside each prompt or workflow, 4torm treats the **Agent itself** as a persistent, first-class unit that moves freely across conversations, meetings, workshops, workflows, and scheduled tasks.

- **Persistent agents**: Each agent keeps its own model, work style, role prompt, tools, skills, workspace, and long-term memory.
- **One team, five workspaces**: State a goal in Monsoon to spin up an agent team or cross-workspace collaboration, inspect records, or step in at any time.
- **Cloud & local models out of the box**: Built-in presets cover generic OpenAI-compatible endpoints, DeepSeek, Kimi, Alibaba Cloud Model Studio, Zhipu AI, and MiniMax, plus Ollama, llama.cpp, LM Studio, and vLLM. Both English and Chinese interfaces are built in for Electron desktop and browser.

<p align="center">
  <img src="./docs/public/images/guide/console.webp" alt="Agent Console" width="100%" />
</p>

## Same Agents, Reused and Unified Across Task Forms

An agent is never locked to a single chat or canvas. The same agent can step into **any task form** and be coordinated around a concrete goal—handling quick work in Monsoon or combining Convection, Cyclone, Tradewind, and Tide on demand with isolated records and unified tracking.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/public/images/readme/reuse-en-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/public/images/readme/reuse-en-light.svg" />
    <img src="./docs/public/images/readme/reuse-en-dark.svg" alt="Same agents reused and unified across task forms" width="100%" />
  </picture>
</p>

## Five Workspaces

| Workspace | Manages | Best suited for |
| --- | --- | --- |
| **Monsoon** | Conversations | Ongoing chat with one agent, mid-turn steering, in-place agent teams, and cross-workspace delegation |
| **Convection** | Meeting rooms | Ordered single- or multi-round discussions while a private meeting assistant advises you on the side |
| **Cyclone** | Workshops | Persistent seats and contact links on a collaboration graph with seat memory, rooms, bulletins, and dispatches |
| **Tradewind** | Workflows | Strict dependency graphs or conditional handoff routes with human checkpoints, meeting nodes, and revision loops |
| **Tide** | Automated tasks | Waking existing agents on intervals or daily schedules in rolling sessions or a designated Monsoon thread |

> All five workspaces share the same agents. Describe your goal in Monsoon, and an agent can use enabled collaboration capabilities to create meetings or workshops, build and start workflows, schedule tasks, and track progress in the Collaboration overview. You can open any workspace at any time to inspect records or step in directly.

<!-- After pushing to GitHub, drag readme-overview.mp4 into a GitHub Issue and paste the user-attachments video URL here -->

## Interface Highlights

<table>
  <tr>
    <td width="50%">
      <img src="./docs/public/images/cyclone/workbench.webp" alt="Cyclone Workshop Console" width="100%" /><br />
      <strong>Cyclone · Workshop Console</strong><br />
      <sub>Persistent seats, seat memory, and async dispatches · <a href="./docs/en/modes/cyclone.md">Guide →</a></sub>
    </td>
    <td width="50%">
      <img src="./docs/public/images/tradewind/canvas.webp" alt="Tradewind Workflow Canvas" width="100%" /><br />
      <strong>Tradewind · Workflow Canvas</strong><br />
      <sub>Strict dependencies or conditional revision loops with checkpoints · <a href="./docs/en/modes/tradewind.md">Guide →</a></sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/public/images/tradewind/archive-envelopes.webp" alt="Tradewind Envelope Audit Trail" width="100%" /><br />
      <strong>Tradewind · Envelope Audit Trail</strong><br />
      <sub>Full run records with node context, handoffs, and deliverables · <a href="./docs/en/modes/tradewind.md">Guide →</a></sub>
    </td>
    <td width="50%">
      <img src="./docs/public/images/tide/task.webp" alt="Tide Scheduled Automation" width="100%" /><br />
      <strong>Tide · Scheduled Automation</strong><br />
      <sub>Wake existing agents on intervals or daily clocks for rolling briefs · <a href="./docs/en/modes/tide.md">Guide →</a></sub>
    </td>
  </tr>
</table>

## Tools, Skills, and MCP

4torm extends agents across all five workspaces through three capability layers:

- **Tools** provide executable operations for files, commands, web access, and image reading.
- **Skills** package reusable expertise and working methods in `SKILL.md`, loaded on demand instead of permanently occupying context.
- **MCP** connects external tool services over stdio, Streamable HTTP, and SSE transports.

New agents start with built-in tools and the `browser` skill when installed. Select other skills, custom tools, and MCP tools as needed. Agents in Monsoon and Cyclone seats can also create tools or skills on request. Tool registration requires confirmation. Completed skill directories appear in settings for selection.

<details>
  <summary>Expand to preview Tools, Skills, and MCP Server interfaces</summary>
  <br />
  <table>
    <tr>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/tools.webp" alt="Tool Catalog" width="100%" /><br />
        <sub><a href="./docs/en/extend/tools.md">Tools</a></sub>
      </td>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/skills.webp" alt="Skills" width="100%" /><br />
        <sub><a href="./docs/en/extend/skills.md">Skills</a></sub>
      </td>
      <td width="33%" align="center">
        <img src="./docs/public/images/extend/mcp.webp" alt="MCP Servers" width="100%" /><br />
        <sub><a href="./docs/en/extend/mcp.md">MCP Servers</a></sub>
      </td>
    </tr>
  </table>
</details>

## Quick Start

### Requirements

- Node.js 22.13+ (22.x) or 24+ (Windows CI uses 24.14.0)
- npm 9+

### Install Dependencies

```bash
git clone https://github.com/ccde141/4torm.git
cd 4torm
npm install
npm --prefix server install
```

If Windows PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

For dynamic page fetching with `webfetch_advanced`, run `npx playwright install chromium` from the repository root on the backend machine. Ordinary conversation and static web fetching do not need this download.

### Start

Browser development mode:

```bash
npm run dev
```

Open <http://localhost:5173>.

Desktop development mode:

```bash
npm run electron:dev
```

Production build and server:

```bash
npm run build
npm run start:prod
```

Open <https://localhost:3001>. After building, you can also run `npm run electron:prod` to open the desktop window.

### First Use

1. Open **Models** under **Configuration** in the sidebar, select the provider type matching your service, enter its URL and key, and enable one or more models.
2. Open the Console to create an agent and configure its default model, work style, prompt, tools, and skills.
3. Start a conversation in Monsoon, or organize collaboration in another workspace.

## Documentation

Once the app is running, open the full bilingual documentation site from **Documentation** in the top navigation bar.

| Topic | Documentation |
| --- | --- |
| Setup and troubleshooting | [Introduction](./docs/en/guide/introduction.md) · [Quick Start](./docs/en/guide/getting-started.md) · [Model Providers](./docs/en/guide/providers.md) · [Troubleshooting](./docs/en/guide/troubleshooting.md) |
| Agents, memory, and concepts | [Console and Agent Management](./docs/en/guide/agents.md) · [Memory and Recall](./docs/en/guide/memory.md) · [Core Concepts](./docs/en/guide/concepts.md) |
| Five workspaces | [Monsoon](./docs/en/modes/chat.md) · [Convection](./docs/en/modes/convection.md) · [Cyclone](./docs/en/modes/cyclone.md) · [Tradewind](./docs/en/modes/tradewind.md) · [Tide](./docs/en/modes/tide.md) |
| Extending capabilities | [Tools](./docs/en/extend/tools.md) · [Skills](./docs/en/extend/skills.md) · [MCP](./docs/en/extend/mcp.md) |
| Architecture and desktop | [Overview](./docs/en/architecture/overview.md) · [Data Layout](./docs/en/architecture/data-layout.md) · [Security and Isolation](./docs/en/architecture/security.md) · [Desktop · Electron](./docs/en/architecture/desktop.md) |

Preview the documentation site separately:

```bash
npm run docs:dev
```

Open <http://localhost:5174>.

## Technology Stack

- React 19, TypeScript, and Vite
- Fastify 5
- Electron
- XY Flow
- Server-Sent Events
- Model Context Protocol

## License

[MIT](./LICENSE) © Ccde141

## Links

- [GitHub Issues](https://github.com/ccde141/4torm/issues)
- [Bilibili](https://space.bilibili.com/406091025)
