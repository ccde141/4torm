export type StreamGlyphKind = 'waiting' | 'reasoning' | 'streaming' | 'tool';
export type ToolGlyphKind = 'read' | 'write' | 'run' | 'memory' | 'collaborate' | 'generic';

export function toolGlyphKind(tool?: string): ToolGlyphKind {
  const name = tool?.trim().toLowerCase() ?? '';
  if (/^(?:recall_|memory_|use_skill$)/.test(name)) return 'memory';
  if (/^(?:team_|contact$|ask$|delegate$)|_delegation$/.test(name)) return 'collaborate';
  if (/^(?:edit_|write_|create_|update_|save_|delete_|register_tool$)/.test(name)) return 'write';
  if (/^(?:bash$|exec|run_|start_workflow$|start_discussion$)/.test(name)) return 'run';
  if (/^(?:read_|grep|list_|find_|inspect_)|search/.test(name)) return 'read';
  return 'generic';
}

function ToolMark({ family }: { family: ToolGlyphKind }) {
  switch (family) {
    case 'read': return <>
      <path d="M4 2h5.6l2.5 2.5V14H4zM9.6 2v2.5h2.5" />
      <path className="stream-glyph__scan" d="M5.6 8h4.9" />
    </>;
    case 'write': return <>
      <rect x="2.8" y="2.8" width="10.4" height="10.4" rx="1.4" />
      <path d="M5 5h2M11 5v2M5 11v-2M11 11H9" />
      <path className="stream-glyph__revision" d="M6.4 8h3.2M8 6.4v3.2" />
    </>;
    case 'run': return <>
      <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.5" />
      <path d="m4.3 6.1 2 1.9-2 1.9" />
      <path className="stream-glyph__command" d="M8.5 10h2.8" />
    </>;
    case 'memory': return <>
      <circle cx="8" cy="8" r="1.2" />
      <path className="stream-glyph__echo stream-glyph__echo--inner" d="M5.8 5.8a3.1 3.1 0 0 0 0 4.4m4.4-4.4a3.1 3.1 0 0 1 0 4.4" />
      <path className="stream-glyph__echo stream-glyph__echo--outer" d="M4.1 4.1a5.5 5.5 0 0 0 0 7.8m7.8-7.8a5.5 5.5 0 0 1 0 7.8" />
    </>;
    case 'collaborate': return <>
      <path className="stream-glyph__link" d="M6.5 5.5 4 10m5.5-4.5 2.5 4.5" pathLength="8" />
      <circle cx="8" cy="4" r="1.8" />
      <circle className="stream-glyph__receiver" cx="3.3" cy="11.8" r="1.7" />
      <circle className="stream-glyph__receiver" cx="12.7" cy="11.8" r="1.7" />
    </>;
    case 'generic': return <>
      <rect x="2.7" y="2.7" width="10.6" height="10.6" rx="2.1" />
      <path d="M5 5.6h6M5 10.4h6" />
      <path className="stream-glyph__revision" d="M6.3 8h3.4" />
    </>;
  }
}

export function StreamGlyph({ kind, tool, active = true, size = 16 }: {
  kind: StreamGlyphKind;
  tool?: string;
  active?: boolean;
  size?: 14 | 16;
}) {
  const family = kind === 'tool' ? toolGlyphKind(tool) : undefined;
  const mark = <>
    {kind === 'waiting' && <>
      <path className="stream-glyph__pressure" d="M1.7 5.4C4.7 1.6 10.9 1.6 14.3 5.4" pathLength="16" />
      <path className="stream-glyph__pressure stream-glyph__pressure--lower" d="M1.7 10.7c3 3.8 9.2 3.8 12.6 0" pathLength="16" />
      <path className="stream-glyph__vane" d="m5.4 9.6 5.3-3.2-1.2 3-1.4-1.2-2.7 1.4z" />
    </>}
    {kind === 'reasoning' && <>
      <path d="M5.4 11.6c0-.9-.5-1.3-1-2a4.2 4.2 0 1 1 7.2 0c-.5.7-1 1.1-1 2zm.5 2h4.2m-3.3 1.1h2.4" />
      <path className="stream-glyph__filament" d="m6.4 10.2 1-2 1.2 1 1-1.7" pathLength="8" />
      <g className="stream-glyph__rays">
        <path d="m1.4 3 .95 1" /><path d="M8 1v1.1" /><path d="m14.6 3-.95 1" />
      </g>
    </>}
    {kind === 'streaming' && <>
      <path className="stream-glyph__ink-line" d="M2.5 13.4h10.9" pathLength="12" />
      <g className="stream-glyph__pencil">
        <path d="m3.4 11.6.7-2.7 6.1-6.1 2.1 2.1-6.1 6.1zM9.3 3.7l2.1 2.1m-7.3 3.1 2.1 2.1" />
      </g>
    </>}
    {family && <ToolMark family={family} />}
  </>;
  return <svg className="stream-glyph" data-stream-glyph={kind} data-tool-glyph={family}
    data-active={active || undefined} width={size} height={size} viewBox="0 0 16 16"
    fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false">
    <g className="stream-glyph__outline">{mark}</g>
    {mark}
  </svg>;
}

export function StreamCaret({ active = true }: { active?: boolean } = {}) {
  return <svg className="stream-caret" data-active={active || undefined} width="6" height="14"
    viewBox="0 0 6 14" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"
    aria-hidden="true" focusable="false">
    <path className="stream-glyph__outline" d="M3 2v10" />
    <path d="M3 2v10" />
  </svg>;
}
