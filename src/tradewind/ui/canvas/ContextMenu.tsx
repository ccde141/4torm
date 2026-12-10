import { NodeIcon } from './nodes/NodePresentation';
/**
 * 画布右键菜单 — 节点操作（删除/克隆/编辑）+ 画布空白操作（添加节点）
 */

import { useEffect, useRef } from 'react';
import { nodeItemsForMode, contextMenuKind } from './context-menu-model';
import { useLocale } from '../../../i18n/LocaleContext';

export interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  nodeId: string | null;
  edgeId: string | null;
  flowPosition: { x: number; y: number } | null;
}

interface ContextMenuProps {
  orchestration?: 'strict' | 'handoff';
  menu: ContextMenuState;
  onClose: () => void;
  onDelete: (nodeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClone: (nodeId: string) => void;
  onEdit: (nodeId: string) => void;
  onAddNode: (type: string, position: { x: number; y: number }) => void;
}

export function ContextMenu({ menu, orchestration = 'strict', onClose, onDelete, onDeleteEdge, onClone, onEdit, onAddNode }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu.visible) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as HTMLElement)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menu.visible, onClose]);

  if (!menu.visible) return null;
  const kind = contextMenuKind(menu);

  return (
    <div
      ref={ref}
      className="tw-ctxmenu"
      style={{ left: menu.x, top: menu.y }}
    >
      {kind === 'node' ? (
        <NodeMenu
          nodeId={menu.nodeId!}
          onDelete={onDelete}
          onClone={onClone}
          onEdit={onEdit}
          onClose={onClose}
        />
      ) : kind === 'edge' ? (
        <EdgeMenu edgeId={menu.edgeId!} onDelete={onDeleteEdge} onClose={onClose} />
      ) : (
        <PaneMenu
          orchestration={orchestration}
          position={menu.flowPosition!}
          onAddNode={onAddNode}
          onClose={onClose}
        />
      )}
    </div>
  );
}

function EdgeMenu({ edgeId, onDelete, onClose }: {
  edgeId: string;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <button
      className="tw-ctxmenu__item tw-ctxmenu__item--danger"
      onClick={() => { onDelete(edgeId); onClose(); }}
    >
      <span className="tw-ctxmenu__icon">✕</span> {t('tradewind.canvas.menu.deleteEdge')}
    </button>
  );
}

// ── 节点右键菜单 ──────────────────────────────────────────────────

function NodeMenu({ nodeId, onDelete, onClone, onEdit, onClose }: {
  nodeId: string;
  onDelete: (id: string) => void;
  onClone: (id: string) => void;
  onEdit: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <>
      <button className="tw-ctxmenu__item" onClick={() => { onEdit(nodeId); onClose(); }}>
        <span className="tw-ctxmenu__icon">⚙</span> {t('tradewind.canvas.menu.editNode')}
      </button>
      <button className="tw-ctxmenu__item" onClick={() => { onClone(nodeId); onClose(); }}>
        <span className="tw-ctxmenu__icon">⧉</span> {t('tradewind.canvas.menu.cloneNode')}
      </button>
      <div className="tw-ctxmenu__divider" />
      <button className="tw-ctxmenu__item tw-ctxmenu__item--danger" onClick={() => { onDelete(nodeId); onClose(); }}>
        <span className="tw-ctxmenu__icon">✕</span> {t('tradewind.canvas.menu.deleteNode')}
      </button>
    </>
  );
}

// ── 画布空白右键菜单 ──────────────────────────────────────────────

function PaneMenu({ position, orchestration, onAddNode, onClose }: {
  position: { x: number; y: number };
  orchestration: 'strict' | 'handoff';
  onAddNode: (type: string, pos: { x: number; y: number }) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <>
      <div className="tw-ctxmenu__title">{t('tradewind.canvas.menu.addNode')}</div>
      {nodeItemsForMode(orchestration).map((item) => (
        <button
          key={item.type}
          className="tw-ctxmenu__item"
          onClick={() => { onAddNode(item.type, position); onClose(); }}
        >
          <span className="tw-ctxmenu__icon" style={{ color: item.color }}><NodeIcon type={item.type} /></span> {t(item.labelKey)}
        </button>
      ))}
    </>
  );
}
