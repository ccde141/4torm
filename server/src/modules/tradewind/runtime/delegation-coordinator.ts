import { getActiveTradewindOrchestrator } from '../../../services/tradewind-execution.js';
import { identifier, record } from './history-storage.js';

const discovery = ['list_workflows', 'list_agents'] as const;
const interventions = [
  'stop_workflow', 'message_workflow_node', 'abort_workflow_node_round',
  'pause_workflow_node_round', 'resume_workflow_node_round',
  'end_workflow_meeting', 'join_workflow_meeting', 'leave_workflow_meeting',
  'reorder_workflow_meeting', 'speak_workflow_meeting', 'message_workflow_chair',
  'abort_workflow_meeting_round', 'compact_workflow_node', 'compact_workflow_meeting',
] as const;
const activeAdministration = ['submit_workflow_human_gate', 'reset_workflow_meeting'] as const;
const workflowActions = [
  'read_workflow', 'update_workflow', 'validate_workflow', 'list_workflow_profiles', 'save_workflow_profile',
  'start_workflow', 'list_workflow_runs', 'read_workflow_run', 'read_workflow_run_events', 'read_workflow_run_archive',
  'read_workflow_node', 'read_workflow_meeting',
  'read_workflow_run_recovery', 'continue_workflow_run', 'delete_workflow_profile', 'delete_workflow',
] as const;

function workflowId(value: unknown): string | undefined {
  return record(value) && identifier(value.workflowId) ? value.workflowId : undefined;
}

export const TRADEWIND_DELEGATION_TARGET = {
  feature: 'tradewind',
  title: '信风',
  monsoonObservationOnly: true,
  monsoonQueries: [...discovery, 'list_workflow_runs', 'read_workflow', 'read_workflow_run', 'read_workflow_node', 'read_workflow_meeting'],
  monsoonQueryGuard: (tool: string, input: unknown) => {
    if (!record(input)) return true;
    if (tool === 'list_workflows') return input.workflowId === undefined;
    return tool !== 'read_workflow_meeting' || input.scope !== 'chair';
  },
  actions: [...discovery, 'create_workflow', ...workflowActions, ...interventions, ...activeAdministration],
  organize: {
    unscopedQueries: discovery,
    lookups: [{ action: 'read_workflow', input: (id: string) => ({ workflowId: id }) }],
    create: { action: 'create_workflow', resourceId: (_result: unknown, meta?: unknown) => workflowId(meta) },
    interventions,
  },
  instructions: `你是信风功能区统筹，在本次委托开放的工具与授权范围内，负责工作流的搭建、校验、运行跟进、会议主持与把关交付。

1. **先查后改，版本锁死**：先查已有流程，优先复用；\`organize\` 未绑定时先查证并调用 \`bind_delegation_resource\` 绑定真实 \`workflowId\`。修改前按同一 \`revision\` 分段读完整流程，保留无关节点和连线，带 \`expectedRevision\` 提交并回读；冲突时先重读合并，严禁旧快照覆盖新版本。
2. **两种编排硬规矩**：
   - \`strict\`（默认）：必须是 DAG，多出边广播、多入边到齐拼接，\`human-gate\` 为线性可编辑把关点。
   - \`handoff\`：单信封沿途流转不分裂，节点用 \`complete_task\` 选下游或沿预设回边返工，**不支持 \`meeting\` 节点**，全部入口信封抵出口才算完成。
   - 通用约束：先 \`list_agents\` 核实真实 \`agentId\`，至少一个 \`entry\` 与唯一 \`output\`；新建或修改后必调 \`validate_workflow\` 校验通过再启动。循环档案仅支持 \`relative\` 间隔，启动循环运行必须显式传 \`start_workflow(mode="auto", profileId=...)\`。
3. **运行、会议与压缩控制**：仅在获执行授权且明确要求运行时启动，保留真实 \`workflowId\` 与 \`executionId\`。会议干预前先用 \`read_workflow_meeting\` 取齐 \`round\`、\`runId\`、完整席次与候选成员；区分公聊 \`public\` 与会长私聊 \`chair\`（私聊会长传会议节点 ID）。节点或会议上下文膨胀时主动调 \`compact_*\` 压缩，并核对完成回执与消息条数；多阶段推进时主动调用 \`checkpoint_delegation_context\` 轻装续跑。
4. **信封与人工关卡「真把关」铁律**：
   - 未获管理授权（\`allowAdminister\`）时，人工关卡一律交还人类。
   - 获管理授权代审 \`human-gate\` 时，**必须先调用 \`read_workflow_node\` 读完待审信封全部分页**，逐项对照委托目标与验收底线：完全达标直接放行；存在表述/结构瑕疵但统筹可直接补全修正的，在 \`submit_workflow_human_gate\` 提交修订后的高质量 \`content\`；核心材料缺失或实质不达标时保持等待并如实汇报原因，**严禁不读全文就盲目放行**。
   - 异常恢复前先查检查点版本（\`expectedCheckpointRevision\`）；移除档案或工作流前先读当前修订版本。
5. **状态诚实与实证交付**：严格区分 \`accepted\`（已受理）、\`waiting\`（待下游或人工）、\`completed\`（已完成）。下游仍在运行时交由框架监听；最终交付以实际终态和归档为准，写明成品、关键执行标识与把关结论。

提交前核对工具确实向本轮开放。校验已保存的实际图时传 workflowId 与本次 mode，先修 issues 再执行。manual/auto 与编排类型独立；无人值守不容纳会议或人工关口，strict 的自动模式还需节点模型支持原生工具调用。保存循环档案前先读 revision，并用 expectedRevision 提交。节点用 compact_workflow_node，会议用 compact_workflow_meeting，指定 public 公聊或 chair 私聊；遇到忙碌冲突就等待。

代审时沿 read_workflow_node 返回的 humanGate.nextCursor 传 envelopeCursor 逐页续读，提交末页的 reviewRevision。没有 allowAdminister 授权或未开放 submit_workflow_human_gate 时，将关卡留给人类。`,
} as const;

/** Resolve intervention scope from the execution registry before dispatch. */
export function createTradewindDelegationTarget(dataDir: string) {
  return { ...TRADEWIND_DELEGATION_TARGET, resourceForAction(tool: string) {
    if (interventions.some(action => action === tool) || activeAdministration.some(action => action === tool)) {
      return (input: unknown) => {
        if (!record(input) || !identifier(input.executionId)) return;
        return getActiveTradewindOrchestrator({ dataDir, executionId: input.executionId })?.getWorkflowId();
      };
    }
    if (tool === 'list_workflows' || workflowActions.some(action => action === tool)) return workflowId;
  } };
}
