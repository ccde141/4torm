/**
 * 信风画布主组件 — @xyflow/react 封装
 *
 * 职责：
 * - 渲染 ReactFlow 画布
 * - 注册自定义节点类型（6 种）+ 自定义边
 * - 处理节点选中、拖放、右键菜单
 */

import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  MiniMap,
  Controls,
  MarkerType,
  type ReactFlowInstance,
  type NodeTypes,
  type EdgeTypes,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { CANVAS_NODE_ITEMS } from './context-menu-model';
import { nodeDisplaySize } from './node-size';
import { EntryNode } from './nodes/EntryNode';
import { OutputNode } from './nodes/OutputNode';
import { AgentNode } from './nodes/AgentNode';
import { MeetingNode } from './nodes/MeetingNode';
import { NoteNode } from './nodes/NoteNode';
import { HumanGateNode } from './nodes/HumanGateNode';
import { TradeWindEdge } from './edges/TradeWindEdge';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { WorkflowInitialViewport, type WorkflowViewportMemory } from './WorkflowInitialViewport';
import { useNodeDragTilt } from './useNodeDragTilt';
import type { WorkflowStoreState, WorkflowStoreActions } from '../hooks/useWorkflowStore';
import type { ExecutionPhase } from '../hooks/execution-phase';

interface TradeWindCanvasProps {
  store: WorkflowStoreState & WorkflowStoreActions;
  executionPhase: ExecutionPhase;
  active?: boolean;
  executionId?: string | null;
  viewports?: WorkflowViewportMemory;
}

const nodeTypes: NodeTypes = {
  entry: EntryNode,
  output: OutputNode,
  agent: AgentNode,
  meeting: MeetingNode,
  note: NoteNode,
  'human-gate': HumanGateNode,
};

const edgeTypes: EdgeTypes = {
  tradewind: TradeWindEdge,
};

const MENU_INIT: ContextMenuState = { visible: false, x: 0, y: 0, nodeId: null, edgeId: null, flowPosition: null };

export function TradeWindCanvas({ store, executionPhase, active = true, executionId, viewports }: TradeWindCanvasProps) {
  const rfInstance = useRef<ReactFlowInstance | null>(null);
  const [menu, setMenu] = useState<ContextMenuState>(MENU_INIT);
  const renderedNodes = useMemo<import('@xyflow/react').Node[]>(() => store.nodes.map(node => ({ ...node, ...nodeDisplaySize(node), data: {
    ...node.data, workflowId: store.workflowId, executionId,
    ...(node.type === 'output' ? { runtimePhase: executionPhase } : {}),
  } })), [store.nodes, store.workflowId, executionPhase, executionId]);
  const renderedEdges = useMemo<import('@xyflow/react').Edge[]>(() => store.edges.map(edge => ({ ...edge,
    data: { ...edge.data, orchestration: store.orchestration },
    ...(store.orchestration === 'handoff' && edge.data?.kind !== 'note'
      ? { markerEnd: { type: MarkerType.ArrowClosed } } : {}),
  })), [store.edges, store.orchestration]);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: { id: string }) => {
      store.selectNode(node.id);
    },
    [store],
  );

  const onPaneClick = useCallback(() => {
    store.selectNode(null);
    setMenu(MENU_INIT);
  }, [store]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const dragTilt = useNodeDragTilt(canvasRef, active);

  const updateResizeHitArea = useCallback(({ zoom }: Viewport) => {
    const style = canvasRef.current?.style;
    const scale = String(1 / zoom);
    if (style && style.getPropertyValue('--tw-resize-edge-scale') !== scale) {
      style.setProperty('--tw-resize-edge-scale', scale);
    }
  }, []);

  /** 计算相对于 canvas 容器的菜单坐标（修正 fixed 定位被 backdrop-filter 破坏的问题） */
  const getMenuPos = useCallback((clientX: number, clientY: number) => {
    if (!canvasRef.current) return { x: clientX, y: clientY };
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }, []);

  /** 节点右键 */
  const onNodeContextMenu = useCallback(
    (event: React.MouseEvent, node: { id: string }) => {
      event.preventDefault();
      const pos = getMenuPos(event.clientX, event.clientY);
      setMenu({ visible: true, x: pos.x, y: pos.y, nodeId: node.id, edgeId: null, flowPosition: null });
    },
    [getMenuPos],
  );

  /** 画布空白右键 */
  const onPaneContextMenu = useCallback(
    (event: React.MouseEvent | MouseEvent) => {
      event.preventDefault();
      if (!rfInstance.current) return;
      const clientX = (event as MouseEvent).clientX;
      const clientY = (event as MouseEvent).clientY;
      const flowPos = rfInstance.current.screenToFlowPosition({ x: clientX, y: clientY });
      const pos = getMenuPos(clientX, clientY);
      setMenu({ visible: true, x: pos.x, y: pos.y, nodeId: null, edgeId: null, flowPosition: flowPos });
    },
    [getMenuPos],
  );

  /** 拖放：从 NodePalette 拖入新节点 */
  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const type = event.dataTransfer.getData('application/tradewind-node');
      if (!type || !rfInstance.current) return;
      const position = rfInstance.current.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      store.addNode(type, position);
    },
    [store],
  );

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, []);

  /** 右键边：打开与节点一致的上下文菜单 */
  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: { id: string }) => {
      event.preventDefault();
      const pos = getMenuPos(event.clientX, event.clientY);
      setMenu({ visible: true, x: pos.x, y: pos.y, nodeId: null, edgeId: edge.id, flowPosition: null });
    },
    [getMenuPos],
  );

  return (
    <div className="tw-canvas" ref={canvasRef}>
      <ReactFlow
        {...dragTilt}
        nodes={renderedNodes}
        edges={renderedEdges}
        deleteKeyCode={active ? ['Backspace', 'Delete'] : null}
        onNodesChange={store.onNodesChange}
        onEdgesChange={store.onEdgesChange}
        onConnect={store.onConnect}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        onNodeContextMenu={onNodeContextMenu}
        onPaneContextMenu={onPaneContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onInit={(instance) => {
          rfInstance.current = instance;
          updateResizeHitArea(instance.getViewport());
        }}
        onViewportChange={updateResizeHitArea}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        defaultEdgeOptions={{ type: 'tradewind' }}
        proOptions={{ hideAttribution: true }}
      >
        <WorkflowInitialViewport active={active} workflowId={store.workflowId} memory={viewports} />
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="rgba(255,255,255,0.04)" />
        <Controls showInteractive={false} className="tw-controls" />
        <MiniMap
          className="tw-minimap"
          nodeColor={(node) => {
            return CANVAS_NODE_ITEMS.find(item => item.type === node.type)?.color ?? '#a8b9c7';
          }}
          maskColor="rgba(15, 23, 42, 0.8)"
        />
      </ReactFlow>
      <ContextMenu
        orchestration={store.orchestration}
        menu={menu}
        onClose={() => setMenu(MENU_INIT)}
        onDelete={(id) => store.deleteNode(id)}
        onDeleteEdge={(id) => store.deleteEdge(id)}
        onClone={(id) => store.cloneNode(id)}
        onEdit={(id) => store.selectNode(id)}
        onAddNode={(type, pos) => store.addNode(type, pos)}
      />
    </div>
  );
}
