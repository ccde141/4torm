import { useMemo, useState } from 'react';
import BoundedText from '../../engine/text-display/BoundedText';
import type { ChatMessage } from '../../types';
import { formatTimestamp } from '../../utils/time';
import { computeDiffView, type DiffLine } from '../../utils/diff';
import { useLocale } from '../../i18n/LocaleContext';
import ToolRecordDetails from './ToolRecordDetails';
import { useProcessFade } from './useProcessFade';

/** 单次展示的最大 diff 行数，超出截断（write_file 写大文件时防止卡死）。 */
const MAX_LINES = 400;

type ToolCall = NonNullable<ChatMessage['toolCall']>;

/** 识别文件改动类工具，并把杂乱的参数别名归一成 { path, before, after }。 */
export function parseFileEdit(toolCall: ToolCall): { kind: 'edit' | 'write'; path: string; before: string; after: string } | null {
  const name = toolCall.toolName;
  const p = (toolCall.params || {}) as Record<string, unknown>;
  const str = (v: unknown) => (v == null ? '' : String(v));
  const path = str(p.filePath || p.file_path || p.path);

  if (name === 'edit_file') {
    return { kind: 'edit', path, before: str(p.oldString || p.old_str || p.oldStr), after: str(p.newString || p.new_str || p.newStr) };
  }
  if (name === 'write_file') {
    // 覆盖写入时旧内容由侧通道（toolCall.diff.before）带来，可渲染真实 diff；新建文件无 before → 全新增
    return { kind: 'write', path, before: str(toolCall.diff?.before), after: str(p.content) };
  }
  return null;
}

function DiffRows({ lines, hiddenLabel, trackEdgeDistance, label }: {
  lines: DiffLine[]; hiddenLabel: (count: number) => string; trackEdgeDistance?: boolean; label: string;
}) {
  const { viewport, content } = useProcessFade(!!trackEdgeDistance, false, false, trackEdgeDistance);
  const shown = lines.slice(0, MAX_LINES);
  const hidden = lines.length - shown.length;
  const rows = <>
    {shown.map((line, index) => {
      const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
      return (
        <div key={index} className="tool-file-diff__row" data-change={line.type}>
          <span className="tool-file-diff__sign">{sign}</span>
          <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', paddingRight: 'var(--space-2)' }}>{line.text || ' '}</span>
        </div>
      );
    })}
    {hidden > 0 && (
      <div style={{ padding: 'var(--space-1) var(--space-2)', fontSize: 'var(--text-xs)', color: 'var(--color-text-tertiary)', fontFamily: 'var(--font-mono)' }}>
        {hiddenLabel(hidden)}
      </div>
    )}
  </>;
  return trackEdgeDistance ? <div className="process-scroll-text-surface">
    <div className="tool-file-diff process-scroll-edges" ref={viewport} tabIndex={0} role="region" aria-label={label}>
      <div ref={content}>{rows}</div>
    </div>
  </div> : <div className="tool-file-diff">{rows}</div>;
}

export default function FileDiffCard({ toolCall, edit, actions, timestamp, trackEdgeDistance }: {
  toolCall: ToolCall;
  edit: NonNullable<ReturnType<typeof parseFileEdit>>;
  actions?: React.ReactNode;
  timestamp?: string;
  trackEdgeDistance?: boolean;
}) {
  // edit_file 默认展开（改动小、就是要看的）；write_file 默认折叠（可能很大）
  const [expanded, setExpanded] = useState(edit.kind === 'edit');
  const { t } = useLocale();
  // 关键：diff 计算要 memo，且对大文件退回廉价摘要——否则 O(m×n) LCS 会在每次渲染冻死整页
  const view = useMemo(() => computeDiffView(edit.before, edit.after), [edit.before, edit.after]);
  const { add, del } = view;
  const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
  const dir = edit.path.slice(0, edit.path.length - fileName.length);
  const isError = toolCall.status === 'error';
  const isRunning = toolCall.status === 'pending' || toolCall.status === 'running';

  return (
    <div className="chat__message chat__message--assistant chat__message--tool tool-file-edit">
      <div className="chat__avatar" style={{ background: 'var(--color-accent)', color: 'var(--color-on-accent)' }}>{edit.kind === 'edit' ? '✏️' : '📝'}</div>
      <div className={`chat__bubble${isRunning ? ' chat__tool-running' : ''}`} style={{ minWidth: '280px', maxWidth: '100%' }}>
        <button
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', cursor: 'pointer', userSelect: 'none', appearance: 'none', border: 'none', background: 'none', font: 'inherit', color: 'inherit', padding: 0, width: '100%', textAlign: 'left' }}
        >
          <span style={{ fontSize: '10px', transition: 'transform 0.2s', transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)' }}>▶</span>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-sm)', fontWeight: 'var(--font-semibold)', color: 'var(--color-accent)' }}>
            {toolCall.toolName}
          </span>
          <span style={{ flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' }} title={edit.path}>
            <span style={{ color: 'var(--color-text-tertiary)' }}>{dir}</span><span style={{ color: 'var(--color-text-secondary)' }}>{fileName}</span>
          </span>
          {add > 0 && <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--tool-diff-add)' }}>+{add}</span>}
          {del > 0 && <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--text-xs)', color: 'var(--tool-diff-del)' }}>−{del}</span>}
          <span data-tool-result={!expanded && !isRunning && !!toolCall.result || undefined}
            style={{ fontSize: 'var(--text-xs)' }}>{isRunning ? t('chat.tool.runningShort') : isError ? '❌' : toolCall.result ? '✅' : ''}</span>
        </button>
        {expanded && (
          <div style={{ marginTop: 'var(--space-2)' }}>
            {view.tooLarge ? (
              <div className="tool-file-diff tool-file-diff--summary">
                {t('chat.diff.tooLarge', { before: del, after: add })}
              </div>
            ) : (
              <DiffRows lines={view.lines} hiddenLabel={count => t('chat.diff.hiddenLines', { count })}
                label={t('chat.tool.result')} trackEdgeDistance={trackEdgeDistance} />
            )}
            {toolCall.result && (
              <div data-tool-result style={{ marginTop: 'var(--space-1)', fontSize: 'var(--text-xs)', color: isError ? '#f85149' : 'var(--color-text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                <BoundedText text={toolCall.result} />
              </div>
            )}
          </div>
        )}
        <ToolRecordDetails params={toolCall.params} result={toolCall.result} trackEdgeDistance={trackEdgeDistance} />
        {actions && <div className="chat__bubble-actions" style={{ marginTop: 'var(--space-1)' }}>{actions}</div>}
        {timestamp && <div className="chat__timestamp" title={formatTimestamp(timestamp, true)}>{formatTimestamp(timestamp)}</div>}
      </div>
    </div>
  );
}
