import { archiveDisplay } from './archive-conversation-view';
import type { RunEventFragment } from './records-client';

const MAX_FORMATTED_ARCHIVE_PAGES = 8;

/** Assemble a short, consistent snapshot. Larger archives remain readable via the original page viewer. */
export async function readFinalDeliveryPages(
  readPage: (offset: number, revision?: string) => Promise<RunEventFragment>,
) {
  const first = await readPage(0);
  const { revision, totalChars } = first;
  if (totalChars > MAX_FORMATTED_ARCHIVE_PAGES * 16_384 || (first.nextOffset !== undefined && !revision)) return null;
  const chunks = [first.text];
  let page = first;
  let readChars = page.text.length;
  while (page.nextOffset !== undefined) {
    if (chunks.length >= MAX_FORMATTED_ARCHIVE_PAGES || page.nextOffset !== readChars
      || readChars === 0 || readChars >= totalChars) return null;
    page = await readPage(readChars, revision);
    if (page.revision !== revision || page.totalChars !== totalChars || !page.text.length) return null;
    if (readChars + page.text.length > totalChars) return null;
    chunks.push(page.text);
    readChars += page.text.length;
  }
  if (readChars !== totalChars) return null;
  const display = archiveDisplay(chunks.join(''), true, 'output');
  return display.kind === 'messages' ? display.items : null;
}
