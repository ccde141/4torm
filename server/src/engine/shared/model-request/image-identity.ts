import { win32 } from 'node:path';
import type { ProviderImage, ContextMessage } from '../types.js';
import { parseTextToolResponse } from '../text-tool-protocol.js';

const IMAGE_NAMING = '此标识对应紧随其后的图片。向用户描述图片时，请原样使用 name（含扩展名）。image_id 用于工具参数和结构化引用。';

export function imageIdentity(image: ProviderImage): string {
  return image.toolIdentity ?? `图片身份 ${JSON.stringify({ name: image.name, image_id: image.id })}。${IMAGE_NAMING}`;
}

export function toolImageIdentity(messages: readonly ContextMessage[], index: number, imageIndex: number): {
  name: string;
  caption: string;
} {
  const message = messages[index];
  const images = message.toolImages!;
  const { id, name } = images[imageIndex];
  let source: unknown;
  let tool = 'unknown';
  let orderedBatch = images.length > 1;
  for (let previous = index - 1; previous >= 0; previous--) {
    const candidate = messages[previous];
    if (candidate.role !== 'assistant') continue;
    const call = candidate.toolCalls?.find(item => item.id === message.toolCallId);
    const parsed = parseTextToolResponse(candidate.content);
    const textCall = !message.toolCallId && parsed.kind === 'tool-call' ? parsed : undefined;
    if (call || textCall) {
      tool = call?.name ?? textCall!.name;
      try {
        const args = call ? JSON.parse(call.arguments) : textCall!.arguments;
        source = args.filePath ?? args.path ?? args.imagePath ?? args.filename;
        if (tool === 'read_image' && Array.isArray(args.filePaths)) {
          // A partial batch no longer proves which input belongs to each stored image.
          const complete = args.filePaths.length === images.length;
          source = complete ? args.filePaths[imageIndex] : undefined;
          orderedBatch &&= complete;
        }
      } catch { /* Unknown source remains explicitly unknown. */ }
      break;
    }
    if (candidate.toolCalls?.length || parsed.kind === 'tool-call') break;
  }
  // Existing read_image results may predate the persisted original name.
  const sourceName = tool === 'read_image' && images.length === 1
    && /^tool-image-\d+\.(?:png|jpg|webp|gif)$/i.test(name) && typeof source === 'string'
    ? win32.basename(source) : '';
  const displayName = sourceName || name;
  return { name: displayName, caption: `工具图片身份 ${JSON.stringify({ name: displayName, image_id: id,
    ...(orderedBatch ? { ordinal: imageIndex + 1 } : {}),
    tool_call_id: message.toolCallId ?? null, tool, source: typeof source === 'string' ? source : 'unknown' })}。${IMAGE_NAMING}${orderedBatch ? '同名图片按 ordinal 或 source 区分。' : ''}` };
}
