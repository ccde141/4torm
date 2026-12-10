# 技能 · 使用与制作

技能是可以反复分配给不同 Agent 的领域知识与工作方法。它主要由一份 `SKILL.md` 提示词组成，也可以附带完成该类任务所需的专用脚本工具。

## 使用技能

在控制台的 Agent 配置页面中选择技能即可启用。新建 Agent 时，仅已安装的 `browser` 技能默认选中，也可以在保存前取消。编辑已有 Agent 时，系统会保留原来的选择。

技能说明不会一直占用 Agent 的上下文。Agent 会在判断任务需要时主动加载对应技能，因此启用技能代表允许它使用这份知识，并不意味着每次对话都会完整注入。

技能可以附带专用工具。启用技能后，这些工具会自动加入 Agent 的可用工具列表，不需要再从全局工具中重复选择。工具本身的读写、删除或命令执行能力仍按工具配置生效，启用前可以在技能预览中查看其说明和附带工具。

![技能管理与分组列表](/images/extend/skills.webp)

## 技能元数据（SkillMeta）

技能的元数据保存在 `config.json` 中。服务端以目录名作为 `id`，根据目录中是否存在 `tools.json` 自动填写 `hasTools`。

```typescript
export interface SkillMeta {
  id: string;          // 目录名，唯一标识（如 "web-search"）
  name: string;        // 显示名称
  description: string; // 功能描述
  category: string;    // 分类（自由文本）
  version: string;     // 版本号
  author: string;      // 作者
  hasTools: boolean;   // 是否包含 tools.json（运行时自动检测）
}
```

## 存储布局

```
data/skills/
  {skillId}/                    ← 每 skill 一个目录, 目录名 = skill id
    config.json                 ← SkillMeta (不含 hasTools, 服务端动态检测)
    SKILL.md                    ← 提示词内容 (Markdown, LLM 可见)
    tools.json                  ← (可选) 工具定义数组, 格式同 ToolDef
    executors/                  ← (可选) 工具执行器
      {toolName}.js             ← export default async function(args, ctx) { ... }
```

## SKILL.md 提示词内容

`SKILL.md` 定义 Agent 如何使用该技能。Agent 通过内置 `use_skill` 工具按需加载它。技能说明以工具结果形式进入当前对话，之后可随会话一起压缩。

文件使用普通 Markdown。可以按角色、工作流程、输出格式和约束来写，例如：

```markdown
# 发布检查技能

你是发布核对助手。发布前先检查会阻止交付的问题。

## 检查顺序
1. 确认必需配置已填写。
2. 检查发布材料中的链接能否打开。
3. 核对公开文件是否包含密钥或其他敏感信息。

## 输出格式
每条问题单独一行：`[级别] 文件:位置 — 问题描述 + 修改建议`
```

## 创建和管理技能

在 Skills 管理页面中点击「新建技能」，填写技能文件夹名、显示名称、分类、描述和 `SKILL.md` 内容后即可创建。

技能页面按分类分组展示。可以直接在技能卡片上切换已有分类或新建分类，无需手动编辑 `config.json`。

技能文件夹名是本地保存时使用的稳定名称，只能包含小写字母、数字、连字符和下划线。

Agent 自己也可以根据任务需要创建技能。它会在 `data/skills/` 下写入完整的技能目录；至少包含 `config.json` 和 `SKILL.md`。系统自动扫描热装载，不需要再经过单独的注册确认。技能附带额外脚本工具时，还需要提供 `tools.json` 和对应的 `executors/`。

创建成功后，技能会出现在 Agent 配置页面中。为需要该技能的 Agent 手动启用。

外部的纯指南技能包也可以通过 `npm run skill:install -- --source <技能目录或SKILL.md> --data-dir <data目录>` 安装。安装器生成元数据并保留指南原文及支持的相对资料引用，同名技能不会覆盖。它不会安装依赖、执行脚本或授予外部工具权限；需要 MCP 的技能仍须先连接服务，再为 Agent 选择工具。参考[视觉桌面工具示例](./mcp#视觉桌面工具示例)。

移除技能需要再次确认。若技能仍被某个 Agent 使用，系统会拒绝移除并列出相关 Agent；先取消关联，再回到 Skills 页面移除。

## 技能工具(Skill Tools)

Skill 可通过 `tools.json` 和 `executors/` 目录携带专属工具。

### tools.json 格式

与 `tools/registry.json` 中的 `ToolDef` 结构一致(不要求包含 TS 层面的全部字段):

```json
[
  {
    "name": "my_skill_tool",
    "description": "专属工具描述",
    "category": "custom",
    "dangerous": false,
    "executorType": "builtin",
    "executorFile": "my_skill_tool",
    "parameters": {
      "type": "object",
      "properties": {
        "param1": { "type": "string", "description": "参数说明" }
      },
      "required": ["param1"]
    }
  }
]
```

### 工具查找与覆盖顺序

系统按以下顺序查找工具定义：

```text
1. 内置工具
2. 全局自定义工具（data/tools/registry.json）
3. 技能附带工具（data/skills/*/tools.json）
```

执行脚本的位置由工具定义的来源决定：

```text
技能工具 → data/skills/{skillId}/executors/{executorFile}.js
全局工具 → data/tools/executors/{executorFile}.js
```

技能工具不能覆盖内置工具或全局自定义工具。自定义工具与技能工具重名时，系统会报告名称冲突。技能缺少自己的执行器时，调用会报错，不会回退到全局目录执行同名脚本。

### 与全局工具的区别

| 特性 | 全局自定义工具（`registry.json`） | 技能工具（`tools.json`） |
|---|---|---|
| 存储位置 | `data/tools/` | `data/skills/{id}/` |
| 独立存在 | 是 | 归属于某个技能 |
| 管理页面 | 工具页面 | 技能页面，卡片上有「含工具」标记 |
| 启用方式 | 在控制台单独勾选 | 随所属技能自动加入 |
| 执行器位置 | 全局 `executors/` | 技能自身的 `executors/` |

## Agent 与技能分配

在控制台打开 Agent 配置的「技能」标签，勾选或取消已安装的技能。启用的技能 ID 列表保存在 `data/agents/{agentId}/.workspace/config.json` 的 `skills` 字段中。

技能目录中有 `tools.json` 时，界面会显示「含工具」标记。启用该技能，其附带工具就会一起生效。

## 运行时加载机制

### 提示词加载 — `use_skill` 按需注入

启用技能后，Agent 可以从 `use_skill` 的工具说明里看到可用的技能 ID，例如 `browser` 和 `git-ops`。当任务需要其中一项技能时，Agent 才调用它来读取 `SKILL.md`。只有被读取的说明会进入当前对话，之后可随 `/compact` 压缩。

加载时会拦截名称中的 `/`、`\` 和 `..`，防止读取技能目录以外的文件。`git-ops` 这样的带连字符名称可以正常使用。

### 技能工具合并

每次执行前，系统会从该 Agent 已启用的技能中收集工具定义，按名称去重后合并到可用工具列表中。

## API 参考

| 接口 | 方法 | 路径 | 说明 |
|---|---|---|---|
| 技能列表 | `GET` | `/api/skills/list` | 扫描 `data/skills/`，返回技能元数据列表 |
| 技能文件读取 | `GET` | `/api/storage/read?path=skills/{id}/SKILL.md` | 读取技能说明 |
| 修改分类 | `PATCH` | `/api/skills/{id}/category` | 更新技能分类 |
| 技能删除 | `DELETE` | `/api/skills/{id}` | 检查 Agent 引用后删除技能 |

修改分类时，在 JSON 请求体中传入新分类 `category` 和上次读取的分类 `expectedCategory`。若其他人已更改分类，接口返回 `409`；请重新读取当前分类，再确认是否修改。

## 快速上手示例

### 示例:含工具的 Git 技能

**目录结构:**

```
data/skills/git-ops/
  config.json
  SKILL.md
  tools.json          ← 定义 git_status / git_diff
  executors/
    git_status.js
    git_diff.js
```

**executors/git_status.js:**

```javascript
import { execSync } from 'child_process'

export default async function (args, ctx) {
  const output = execSync('git status --short', {
    encoding: 'utf-8',
    cwd: ctx.workspaceDir,
    timeout: 10000,
  })
  return output || '(工作区干净)'
}
```

**SKILL.md:**

```markdown
# Git Ops 技能

你是 Git 操作专家。使用 git_status 和 git_diff 工具查看仓库状态。

## 工作流程
1. 先用 git_status 查看整体状态
2. 根据需要读取具体文件的 diff
3. 总结变更内容
```

分配给 Agent 后,运行时该 Agent 的工具列表 = 配置的全局工具 + `git_status` + `git_diff`(自动合并去重);来自该 Skill 的工具使用它自己的 executors，不回退到全局脚本。

> 工具定义的完整字段见[工具制作](./tools)。
