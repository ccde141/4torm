const MAX_PREVIEW_CHARS = 4_000;

export function handoffContentPreview(content: string, alreadyTruncated = false): {
  content: string; truncated?: true;
} {
  if (content.length <= MAX_PREVIEW_CHARS) {
    return { content, ...(alreadyTruncated ? { truncated: true } : {}) };
  }
  const last = content.charCodeAt(MAX_PREVIEW_CHARS - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_PREVIEW_CHARS - 1 : MAX_PREVIEW_CHARS;
  return { content: content.slice(0, end), truncated: true };
}
