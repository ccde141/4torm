# Skills · Usage and Development

Skills are reusable domain knowledge and working methods assignable to different agents. A skill is primarily a `SKILL.md` prompt and may include dedicated script tools.

## Using Skills

Enable skills in an agent's Console configuration. For a new agent, only the `browser` skill is preselected when installed. You can deselect it. Existing agents retain their saved choices.

Instructions do not permanently consume context. An agent loads an enabled skill with `use_skill` when relevant. Bundled tools are added automatically, while their write, delete, and command capabilities still apply normally and remain visible in skill preview.

![Skills management and grouped skill list](/images/extend/skills.webp)

## Skill Metadata (SkillMeta)

Skill metadata is saved in `config.json`. The server uses the directory name as the `id` and sets `hasTools` automatically when it finds `tools.json`.

```typescript
export interface SkillMeta {
  id: string;          // directory name and unique ID (e.g. "web-search")
  name: string;        // display name
  description: string; // what the skill does
  category: string;    // category (free text)
  version: string;     // version number
  author: string;      // author
  hasTools: boolean;   // whether tools.json exists (detected at runtime)
}
```

## Storage Layout

```text
data/skills/{skillId}/
├── config.json
├── SKILL.md
├── tools.json          # optional
└── executors/          # optional
    └── {toolName}.js
```

## Writing SKILL.md

`SKILL.md` tells an agent how to use the skill. The built-in `use_skill` tool returns these instructions when the agent needs them. They can later be compacted with the conversation.

Use ordinary Markdown. A role, workflow, output format, and constraints can help the agent apply the skill. For example:

```markdown
# Release Check

Review the release materials for issues that would block publication.

## Checks
1. Verify that all required configuration is present.
2. Check that links in the release materials open.
3. Check public files for keys or other sensitive information.

## Output
Report each issue on its own line: `[severity] file:location — problem and suggested fix`
```

## Create and Manage Skills

Use **New Skill** to set a stable folder name, display name, category, description, and `SKILL.md`. Folder names allow lowercase letters, digits, hyphens, and underscores.

The Skills page groups skills by category. You can choose an existing category or create one directly from the skill card without editing `config.json`.

Agents may also create complete directories under `data/skills/`, containing at least `config.json` and `SKILL.md`. Automatic scanning hot-loads them without a separate registration confirmation. Skills with tools also provide `tools.json` and `executors/`.

New skills appear in agent settings. Enable them for agents that need them.

External guide-only packages can be installed with `npm run skill:install -- --source <skill-directory-or-SKILL.md> --data-dir <data-directory>`. The installer generates metadata while retaining the guide and supported relative file references. It refuses to overwrite an existing skill, does not execute scripts or install dependencies, and grants no external tools. Skills using MCP still require a connected service and explicit agent tool selection. See the [visual desktop example](./mcp#visual-desktop-example).

Removal requires confirmation. If an agent still references the skill, deletion is rejected with the relevant agents listed. Remove those assignments first.

## Skill Tools

Skills may bundle dedicated tools through `tools.json` and an `executors/` directory.

### tools.json Format

`tools.json` uses the same `ToolDef` structure as the global registry:

```json
[
  {
    "name": "my_skill_tool",
    "description": "A tool dedicated to this skill",
    "category": "custom",
    "dangerous": false,
    "executorType": "builtin",
    "executorFile": "my_skill_tool",
    "parameters": {
      "type": "object",
      "properties": { "param1": { "type": "string" } },
      "required": ["param1"]
    }
  }
]
```

### Tool Lookup and Override Order

When an agent calls a tool, definitions are resolved in this order:

```text
1. Built-in tools
2. Global custom tools (data/tools/registry.json)
3. Skill-bundled tools (data/skills/*/tools.json)
```

The definition's source determines where its executor script is loaded from:

```text
Skill tool  → data/skills/{skillId}/executors/{executorFile}.js
Global tool → data/tools/executors/{executorFile}.js
```

A skill cannot override a built-in or global custom tool. If a custom tool and a skill tool share a name, the system reports a conflict. A skill tool missing its own executor fails explicitly and never falls back to a global script with the same name.

### Differences from Global Tools

| Property | Global custom tool (`registry.json`) | Skill tool (`tools.json`) |
|---|---|---|
| Location | `data/tools/` | `data/skills/{id}/` |
| Independent | Yes | Belongs to a skill |
| Management UI | Tools page | Skills page, marked with a tool badge |
| Enablement | Selected individually in the Console | Added automatically with the skill |
| Executor location | Global `executors/` | The skill's own `executors/` |

## Assign Skills to Agents

Open the **Skills** tab in the agent's Console configuration to enable or disable installed skills. The selected skill IDs are saved in the `skills` field of `data/agents/{agentId}/.workspace/config.json`.

When a skill directory contains `tools.json`, the interface shows a tool badge. Enabling the skill also enables its bundled tools.

## Runtime Loading

### On-Demand Instructions

The description of `use_skill` lists the skill IDs available to the agent, such as `browser` and `git-ops`. The agent calls it to read `SKILL.md` when a task needs that skill. Only instructions the agent reads enter the current conversation. They can later be compacted with `/compact`.

The loader rejects `/`, `\`, and `..` in skill names to prevent access outside the skill directory. Hyphenated IDs such as `git-ops` are valid.

### Tool Assembly

Before execution, the system collects tool definitions from the agent's enabled skills, deduplicates them by name, and merges them into its available tool list.

## API Reference

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/skills/list` | Scan `data/skills/` and return skill metadata |
| `GET` | `/api/storage/read?path=skills/{id}/SKILL.md` | Read the skill instructions |
| `PATCH` | `/api/skills/{id}/category` | Update the skill's category |
| `DELETE` | `/api/skills/{id}` | Delete after checking agent references |

To update a category, send the new `category` and the last category you read (`expectedCategory`) in the JSON body. If someone has changed the category in the meantime, the API returns `409`. Read the current category before deciding whether to apply the change.

## Quick Example

### Example: Git Skill with Tools

Directory structure:

```text
data/skills/git-ops/
├── config.json
├── SKILL.md
├── tools.json          # defines git_status and git_diff
└── executors/
    ├── git_status.js
    └── git_diff.js
```

`executors/git_status.js`:

```javascript
import { execSync } from 'child_process'

export default async function (args, ctx) {
  const output = execSync('git status --short', {
    encoding: 'utf-8',
    cwd: ctx.workspaceDir,
    timeout: 10000,
  })
  return output || '(working tree clean)'
}
```

`SKILL.md`:

```markdown
# Git Ops

You are a Git operations specialist. Use git_status and git_diff to inspect the repository.

## Workflow
1. Run git_status to inspect the overall state
2. Read file diffs as needed
3. Summarize the changes
```

After assignment, the agent receives its selected global tools plus `git_status` and `git_diff`, deduplicated automatically. A tool originating from this skill uses its own executor. Missing skill executors fail explicitly instead of falling back to a global script with the same name.

See [Tools](./tools) for every tool-definition field.
