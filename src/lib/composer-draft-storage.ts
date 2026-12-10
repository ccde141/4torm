/** The renderer owns this text snapshot for the lifetime of the current window. */
export function readComposerDraftRows(key: string): string[][] {
  try {
    const saved = window.sessionStorage.getItem(key);
    const rows: unknown = saved === null ? [] : JSON.parse(saved);
    return Array.isArray(rows)
      ? rows.filter((row): row is string[] => Array.isArray(row) && row.every(value => typeof value === 'string'))
      : [];
  } catch {
    return [];
  }
}

export function writeComposerDraftRows(key: string, rows: string[][]): void {
  try {
    if (rows.length) window.sessionStorage.setItem(key, JSON.stringify(rows));
    else window.sessionStorage.removeItem(key);
  } catch {
    // If storage is disabled or full, the editor still keeps its current draft in memory.
  }
}
