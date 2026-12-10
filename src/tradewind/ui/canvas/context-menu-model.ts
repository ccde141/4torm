export const CANVAS_NODE_ITEMS = [
  { type: 'entry', labelKey: 'tradewind.canvas.node.entry', color: '#83b6e8' },
  { type: 'agent', labelKey: 'tradewind.canvas.node.agent', color: '#dab881' },
  { type: 'meeting', labelKey: 'tradewind.canvas.node.meeting', color: '#bdabe0' },
  { type: 'human-gate', labelKey: 'tradewind.canvas.node.gate', color: '#d5c78d' },
  { type: 'note', labelKey: 'tradewind.canvas.node.note', color: '#d0bc8e' },
  { type: 'output', labelKey: 'tradewind.canvas.node.output', color: '#89c4a3' },
] as const;

export function nodeItemsForMode(orchestration: 'strict' | 'handoff') {
  return CANVAS_NODE_ITEMS.filter(item => orchestration !== 'handoff' || item.type !== 'meeting');
}

export function contextMenuKind(target: {
  nodeId: string | null;
  edgeId: string | null;
}): 'node' | 'edge' | 'pane' {
  if (target.nodeId) return 'node';
  if (target.edgeId) return 'edge';
  return 'pane';
}
