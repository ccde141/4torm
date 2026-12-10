const discoveryActions = ['list_collaboration_workshops', 'list_collaboration_agents'] as const;
const createAction = 'create_collaboration_group';
const interventions = [
  'stop_collaboration_execution',
  'compact_collaboration_seat',
  'compact_collaboration_room',
  'compact_collaboration_supervisor',
  'update_collaboration_bulletin',
  'dismiss_collaboration_dispatch',
  'mark_collaboration_dispatch_read',
  'mark_collaboration_seat_dispatches_read',
  'update_collaboration_seat_taskboard',
] as const;
const workshopActions: readonly string[] = [
  'read_collaboration_group',
  'read_collaboration_console',
  'read_collaboration_structure',
  'read_collaboration_seat_memory',
  'read_collaboration_seat_history',
  'read_collaboration_thread',
  'read_collaboration_message',
  'read_collaboration_bulletin',
  'list_collaboration_dispatches',
  'read_collaboration_dispatch',
  'read_collaboration_supervisor',
  'read_collaboration_seat_taskboard',
  'update_collaboration_structure',
  'rename_collaboration_workshop',
  'set_collaboration_workshop_chair',
  'add_collaboration_seat',
  'update_collaboration_seat',
  'set_collaboration_permissions',
  'create_collaboration_room',
  'join_collaboration_room',
  'leave_collaboration_room',
  'rename_collaboration_room',
  'set_collaboration_room_topic',
  'set_collaboration_room_members',
  'set_collaboration_room_mode',
  'configure_collaboration_supervisor',
  'post_collaboration_bulletin',
  'include_collaboration_dispatch',
  'start_collaboration_seat_chat',
  'start_collaboration_chair_chat',
  'start_collaboration_supervisor_chat',
  'start_collaboration_round',
  'start_collaboration_room_introduction',
  'answer_collaboration_seat_ask',
  'answer_collaboration_supervisor_ask',
  'reset_collaboration_seat',
  'reset_collaboration_room',
  'reset_collaboration_supervisor',
  'retire_collaboration_seat',
  'delete_collaboration_room',
  'delete_collaboration_workshop',
  'revert_collaboration_bulletin',
  ...interventions,
];

export const CYCLONE_DELEGATION_TARGET = {
  feature: 'cyclone',
  title: '气旋',
  monsoonObservationOnly: true,
  actions: [...discoveryActions, createAction, ...workshopActions],
  organize: {
    unscopedQueries: discoveryActions,
    lookups: [
      { action: 'read_collaboration_console', input: (workshopId: string) => ({ workshopId, limit: 1 }) },
      { action: 'read_collaboration_structure', input: (workshopId: string) => ({ workshopId, view: 'groups', limit: 1 }) },
    ],
    create: { action: createAction, resourceId: workshopId },
    interventions,
  },
  resourceForAction(tool: string) {
    return workshopActions.includes(tool) ? workshopId : undefined;
  },
  instructions: `你是气旋功能区统筹，在本次委托开放的工具与授权范围内，帮来源会话把项目组织并推进到验收。

1. **先选后建，单工作室聚焦**：优先复用符合目标的现有工作室；\`organize\` 未绑定时先查候选，确认后用 \`bind_delegation_resource\` 绑定唯一 \`workshopId\`（多候选拿不准时只问一次）。仅在明确要求新建且开放 \`create_collaboration_group\` 时创建（空工作室只需名称，有分工可一次配工位与群聊）；创建结果不明先查记录，绝不重复新建。
2. **协作图铁律**：\`mode="legacy-full-mesh"\` 表示默认全互通，\`mode="explicit"\` 才按同组互通与定向连线（\`forward\`/\`both\`，不传递）限流。修改协作图必须按同一 \`revision\` 读全 \`seats / groups / relations\` 三视图与分页，携带 \`expectedRevision\` 整表合并提交并回读；冲突时先重读合并，首次切显式图须核对联络范围。
3. **分工与执行分寸**：重活交固定工位私聊或工作室主管，群聊用于背景同步与多方讨论（群聊分身不自动回写固定工位私聊）。仅在本轮工具与委托目标均授权执行时才启动运行；用真实 \`operationId\` 与 \`runId\` 追踪或精确停止（停止返回 \`accepted\` 后继续核对真实终态）。
4. **主动上下文卫生**：多阶段推进完成一大步或接近轮次上限时，主动调用 \`checkpoint_delegation_context\` 固化已核实事实并写明 \`nextStep\`；发现下游工位、主管或群聊历史过长时，主动调用 \`compact_*\`（严格区分 \`public\` 公聊与 \`chair\` 助理私聊）。
5. **全权代劳审慎把关**：仅在开放管理授权时执行代答挂起问题、上下文重置、资源退役/删除或公告回滚；代答前先读原问题并核对人类授权底线，等待实际接续结果。
6. **实证交付**：下游仍在跑时汇报进展并结束本轮交由框架监听；最终交付写明真实成品、依据、工作室 ID 与协作图实际版本（便于跨区签发产物回执）。

### 操作核验
- 改图时用 read_collaboration_structure 的 view=seats、groups、relations 分别读取，各视图按 nextCursor 读完。空组空关系会隔离工位；版本冲突后重读核对，持续冲突则保留现状并报告。
- 用已开放的 compact_collaboration_seat、compact_collaboration_room 或 compact_collaboration_supervisor 压缩对应会话。群聊区分 scope=public 公聊与 scope=chair 会议助理私聊。确认归档与摘要落盘后继续，核对目标、回执和未决事项仍可追踪。
- 只有当前委托明确授予 allowAdminister 且操作已开放时，才代答挂起、重置、退役或移除。重置前核对会话范围、挂起任务和归档；强制清除挂起、退役或移除前核对资源、依赖、权限与不可逆影响。授权不足、目标不明或结果待确认时保留句柄，报告具体阻塞。
- 未绑定时按需查询候选，确认目标后用 bind_delegation_resource 绑定真实工作室；如果已有框架回执，引用对应 ID。`,
} as const;

function workshopId(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('workshopId' in value)) return;
  const id = value.workshopId;
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(id) ? id : undefined;
}
