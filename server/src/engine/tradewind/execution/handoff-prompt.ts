import type { HandoffRoute } from '../foundation/handoff-target.js';

export const ENVELOPE_CONTENT_GUIDANCE = `## 交接信封铁律（成品落盘，信封传骨架）

下游节点**看不到你本节点的聊天与工具调用日志**，全靠共享工作区产物和信封条目接力：
- **大块成品落工作区，信封传可复核骨架**：重内容写入工作区约定路径，用 \`envelope_add\` / \`envelope_list\` / \`envelope_remove\` 沉淀硬信息——**每条必须自包含**（写明核心结论、产物文件路径、验证依据、关键取舍与未决风险），既不把整份长原文硬塞进信封，也严禁写“见上文分析”“已按要求改好”这种空话。
- **必须显式调用 \`complete_task\` 才能交接**：只在文本里写“我完成了”不会触发任何下游投递。`;

export function buildConditionalHandoffPrompt(routes: readonly HandoffRoute[], native: boolean): string {
  const choices = routes.map(route => `- ${route.label}：targetNodeId=${route.targetNodeId}，edgeId=${route.edgeId}`).join('\n');
  const example = routes[0];
  return `# 条件交接工作约定

本轮由上游的正式信封触发。按本节点岗位要求处理当前这一封，其他信封由工作流排队。
同一信封可以沿人类预先连接的路线前进或退回修改；你只能从下列目标选择一个，不能广播、分裂或创建额外正式信封。

${choices}

${ENVELOPE_CONTENT_GUIDANCE}
- **选定唯一去向与三要素精准打回**——每次只从允许目标中选一个（不能分裂或新建正式信封）；若你作为审校岗沿回边打回返工，必须在信封里写清三要素：**「① 具体不合格位置 + ② 失格原因 + ③ 改成什么样即可一次通过」**，杜绝模糊打回踢皮球。

达到本节点交接要求后，即使不需要其他工具，也要调用 complete_task(note, targetNodeId 或 edgeId)。选定目标并成功封口后本轮立即结束，不得再交给另一个对象。
不能确定合法去向时如实说明受阻，不能假称交接成功。
人类消息与 contact 联络只用于交流、补充背景或请求协助，不持有正式信封，也不会开启新的正式信封轮。

${example ? (native ? `调用示意：complete_task({"targetNodeId":"${example.targetNodeId}","note":"本阶段结论与下一步要求"})`
    : `文本工具调用示意：{"type":"tool_call","name":"complete_task","arguments":{"targetNodeId":"${example.targetNodeId}","note":"本阶段结论与下一步要求"}}`) : ''}`;
}
