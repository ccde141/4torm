import { NodeIcon } from '../canvas/nodes/NodePresentation';
/**
 * 节点拖拽面板 — 从这里拖出节点到画布
 */

import { nodeItemsForMode } from '../canvas/context-menu-model';
import { useLocale } from '../../../i18n/LocaleContext';

export function NodePalette({ orchestration = 'strict' }: { orchestration?: 'strict' | 'handoff' }) {
  const { t } = useLocale();
  const onDragStart = (event: React.DragEvent, type: string) => {
    event.dataTransfer.setData('application/tradewind-node', type);
    event.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div className="tw-palette">
      <div className="tw-palette__title">{t('tradewind.canvas.palette.nodes')}</div>
      <div className="tw-palette__items">
        {nodeItemsForMode(orchestration).map((item) => (
          <div
            key={item.type}
            className="tw-palette__item"
            draggable
            onDragStart={(e) => onDragStart(e, item.type)}
          >
            <span
              className="tw-palette__icon"
              style={{ color: item.color }}
            >
              <NodeIcon type={item.type} />
            </span>
            <span className="tw-palette__label">{t(item.labelKey)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
