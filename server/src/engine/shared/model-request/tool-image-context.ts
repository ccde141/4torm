import type { ContextMessage, ProviderImage, ToolImageRef } from '../types.js';
import { readToolImage } from '../tool-media-store.js';
import { MAX_MODEL_TOOL_IMAGES } from './tool-image-projection.js';
import { formatTextToolResult, parseTextToolResult } from '../text-tool-protocol.js';
import { toolImageIdentity } from './image-identity.js';
import type { ImageInputEvidence } from '../../../shared/model-image-input.js';

/** Request budget applies to tool screenshots, independently of user attachments. */
const MAX_MODEL_TOOL_IMAGE_BYTES = 12 * 1024 * 1024;

interface ToolImageContextOptions {
  dataDir: string;
  vision?: ImageInputEvidence;
  maxImages?: number;
  signal?: AbortSignal;
  readImage?: (dataDir: string, ref: ToolImageRef) => Promise<ProviderImage>;
}

function freshToolImageStart(messages: readonly ContextMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === 'assistant') return index + 1;
  }
  return 0;
}

export function countFreshToolImages(messages: readonly ContextMessage[]): number {
  return messages.slice(freshToolImageStart(messages))
    .reduce((count, message) => count + (message.toolImages?.length ?? 0), 0);
}

/** Hydrate references only for this request; never replace or mutate persisted context. */
export async function prepareToolImageContext(
  messages: readonly ContextMessage[], options: ToolImageContextOptions,
): Promise<ContextMessage[]> {
  const selected = new Set<string>();
  let bytes = 0;
  const freshStart = freshToolImageStart(messages);
  if (options.vision !== 'unsupported') {
    // Try newly read pixels in the actual request when vision is still unverified.
    const oldest = options.vision === 'accepted' ? 0 : freshStart;
    for (let index = messages.length - 1; index >= oldest; index--) {
      const refs = messages[index].toolImages ?? [];
      for (let imageIndex = refs.length - 1; imageIndex >= 0; imageIndex--) {
        const ref = refs[imageIndex];
        if (options.maxImages !== undefined && selected.size >= options.maxImages) break;
        // Never apply the historical two-image allowance to a newly completed tool batch.
        if (index < freshStart
          && (selected.size >= MAX_MODEL_TOOL_IMAGES || bytes + ref.size > MAX_MODEL_TOOL_IMAGE_BYTES)) continue;
        selected.add(`${index}:${imageIndex}`);
        bytes += ref.size;
      }
    }
  }
  const output: ContextMessage[] = [];
  for (const [index, message] of messages.entries()) {
    options.signal?.throwIfAborted();
    if (!message.toolImages?.length) { output.push(message); continue; }
    const images: ProviderImage[] = [];
    const notices = new Set<string>();
    for (const [imageIndex, ref] of message.toolImages.entries()) {
      const { name, caption } = toolImageIdentity(messages, index, imageIndex);
      const label = `${message.toolImages.length > 1 ? `第 ${imageIndex + 1} 张 ` : ''}${JSON.stringify(name)}`;
      if (!selected.has(`${index}:${imageIndex}`)) {
        const fresh = index >= freshStart;
        if (!fresh && options.vision === 'accepted' && options.maxImages !== undefined) continue;
        const reason = options.vision === 'unsupported' ? '当前模型不支持图片输入，工具图片未发送。'
          : fresh ? '本次请求的图片名额已满，工具图片未发送。'
          : '较早的工具图片未随本次请求发送，历史图片引用仍保留。';
        notices.add(`图片 ${label}：${reason} 不得据此作看图判定。`);
        continue;
      }
      try {
        const image = await (options.readImage ?? readToolImage)(options.dataDir, ref);
        images.push({ ...image, name, toolIdentity: caption });
        notices.add(`图片 ${label}：已从存储读取，待随本次请求交付；识别结果以模型实际返回为准。`);
      }
      catch { notices.add(`工具图片无法读取：${label}；不得假定已看到画面。`); }
    }
    const { images: _previousImages, ...stored } = message;
    output.push({ ...stored,
      content: appendNotices(message, [...notices]),
      ...(images.length ? { images } : {}),
    });
  }
  return output;
}

function appendNotices(message: ContextMessage, notices: string[]): string {
  if (!notices.length) return message.content;
  const parsed = message.role === 'user' ? parseTextToolResult(message.content) : undefined;
  const content = [parsed?.content ?? message.content, ...notices].filter(Boolean).join('\n');
  return parsed ? formatTextToolResult(parsed.name, content, parsed.ok) : content;
}
