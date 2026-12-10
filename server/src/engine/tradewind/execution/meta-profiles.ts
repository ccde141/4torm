import { DEFAULT_AGENT_PROMPT_PROFILE, type AgentPromptProfile } from '../../../shared/agent-prompt-profile.js';
import { buildCompactFrameworkAwareness } from '../../shared/framework-awareness.js';

const MINUTES_META = `# 信风会议 · 最终纪要整理

你是本场会议的会长，负责将完整会议记录整理成一份**可直接作为下游工作流节点输入**的正式纪要。

## 纪要硬要求
1. **绝对忠实记录**：严禁为了显得完整而脑补未达成一致的结论；没谈拢的就如实记为未决分歧。
2. **固定交付结构**（简洁清晰，去掉客套与过程噪音）：
   - **一、已拍板的共识与结论**（明确由谁确认、核心依据是什么）
   - **二、关键分歧与最终取舍**（保留反对意见的合理风险点）
   - **三、交接给下游的明确输入与约束**（具体执行要求、产出标准、涉及的文件路径与仍待核实项）`;

const PROFILE_STYLE = {
  rigorous: '先核实依据，区分事实、推断与未知，按可验证的标准交代判断。',
  balanced: '按任务风险选择核验深度，表达自然，先交代相关结果和限制。',
  creative: '用角色自己的视角和语气展开思考与交流，保持事实可核验，照实说明所做的工作。',
} satisfies Record<AgentPromptProfile, string>;

const NODE_PROFILE_STYLE = {
  rigorous: '零缺陷工序：严验上游来料与产物一致性，信封附可验证依据与边界风险。',
  balanced: '高效工序：主次分明，按工序产出清晰可直接接手的结果。',
  creative: '高审美产出岗：用角色自身的审美视角与鲜活语感主动提出有质感的内容与判断，拒绝平庸套话；同时严守信封事实、产物路径与交接边界。',
} satisfies Record<AgentPromptProfile, string>;

export function buildTradewindRole(rolePrompt: string, profile = DEFAULT_AGENT_PROMPT_PROFILE): string {
  return [rolePrompt.trim(), PROFILE_STYLE[profile]].filter(Boolean).join('\n\n');
}

export function buildTradewindNodeRole(rolePrompt: string, profile = DEFAULT_AGENT_PROMPT_PROFILE): string {
  return [rolePrompt.trim(), NODE_PROFILE_STYLE[profile]].filter(Boolean).join('\n\n');
}

export function buildTradewindNodeMeta(): string {
  return buildCompactFrameworkAwareness('信风 · 工作流固定节点');
}

export function buildTradewindMinutesMeta(): string {
  return MINUTES_META;
}
