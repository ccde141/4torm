// Move a few legible landmarks out of the previous page. The composed frame
// retains all glass, including the surfaces directly behind these glyphs.
const labelSelector = 'header :is(h1, h2, h3), [data-workspace-caption]';

export function visibleDepartureLabels(panel: Element | null, clip: DOMRect, selector = labelSelector) {
  const labels: HTMLElement[] = [];
  for (const label of panel?.querySelectorAll<HTMLElement>(selector) ?? []) {
    if (label.childElementCount || !label.textContent?.trim()) continue;
    const rect = label.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.top < clip.top + 12 || rect.bottom > clip.bottom) continue;
    // Rows outside an inner scrollport may still fall inside the workspace bounds.
    if (document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== label) continue;
    labels.push(label);
    if (labels.length === 24) break;
  }
  return labels;
}

export function prepareWorkspaceDeparture(viewport: HTMLElement, page: string, revision: number) {
  const clip = viewport.getBoundingClientRect();
  const panel = viewport.querySelector(`[data-page="${CSS.escape(page)}"]`);
  const labels = visibleDepartureLabels(panel, clip);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--workspace-clip-left', `${clip.left}px`);
  rootStyle.setProperty('--workspace-clip-top', `${clip.top}px`);
  const tag = String(revision);
  for (const label of labels) label.dataset.workspaceLabel = tag;
  return () => {
    for (const label of labels) {
      if (label.dataset.workspaceLabel === tag) delete label.dataset.workspaceLabel;
    }
  };
}
