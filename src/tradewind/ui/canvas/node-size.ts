/** Reserve the heading, optional detail row, and the action footer at minimum size. */
export function nodeMinimumSize(type?: string) {
  if (type === 'agent') return { minWidth: 160, minHeight: 128 };
  if (type === 'meeting' || type === 'human-gate') return { minWidth: 160, minHeight: 156 };
  return { minWidth: 120, minHeight: 60 };
}

/** Display-only correction for older saved graphs; never rewrite a run snapshot. */
export function nodeDisplaySize(node: { type?: string; width?: number; height?: number }) {
  if (!['agent', 'meeting', 'human-gate'].includes(node.type ?? '')) {
    return { width: node.width, height: node.height };
  }
  const { minWidth, minHeight } = nodeMinimumSize(node.type);
  return { width: Math.max(node.width ?? minWidth, minWidth), height: Math.max(node.height ?? minHeight, minHeight) };
}
