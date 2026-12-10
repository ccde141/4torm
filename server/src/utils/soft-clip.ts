const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

const boundaries = [
  /\r?\n[ \t]*\r?\n/g,
  /\r?\n/g,
  /(?:[。！？]|[.!?](?=\s|$))["'”’」』)\]]*/gu,
  /\s+/gu,
];

function inwardBoundary(text: string, index: number, side: 'head' | 'tail'): number {
  if (graphemes) {
    const part = graphemes.segment(text).containing(index);
    if (!part || part.index === index) return index;
    return side === 'head' ? part.index : part.index + part.segment.length;
  }
  const previous = text.charCodeAt(index - 1), next = text.charCodeAt(index);
  const betweenPair = previous >= 0xd800 && previous <= 0xdbff
    && next >= 0xdc00 && next <= 0xdfff;
  return betweenPair ? index + (side === 'head' ? -1 : 1) : index;
}

/** Keep a prefix/suffix within a UTF-16 budget, preferring a nearby text boundary. */
export function softClipText(text: string, maxChars: number, side: 'head' | 'tail' = 'head'): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (text.length <= limit) return text;
  if (!limit) return '';
  let cut = inwardBoundary(text, side === 'head' ? limit : text.length - limit, side);
  const lookback = Math.min(80, Math.floor(limit / 4));
  const start = side === 'head' ? Math.max(0, cut - lookback) : cut;
  const end = side === 'head' ? cut : Math.min(text.length, cut + lookback);
  const window = text.slice(start, end);
  for (const pattern of boundaries) {
    const matches = [...window.matchAll(pattern)];
    const match = side === 'head' ? matches.at(-1) : matches[0];
    if (!match) continue;
    cut = inwardBoundary(text, start + match.index! + match[0].length, side);
    break;
  }
  return side === 'head' ? text.slice(0, cut) : text.slice(cut);
}
