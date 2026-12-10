import type { ContextMessage, ProviderImage } from '../types.js';
import { frameworkError } from '../framework-error.js';

export interface ModelImageOmission {
  included: number;
  omitted: number;
}

export interface ModelImageInput {
  /** Current user attachments in their original order. */
  imageIds: readonly string[];
  requireAll: boolean;
  limit: number;
  onOmission(omission: ModelImageOmission): void;
}

/** Select pixels for the provider without changing archived attachments or adding prompt text. */
export function selectModelImages(messages: ContextMessage[], input: ModelImageInput, freshToolImages: number) {
  const ids = new Set(input.imageIds);
  const order = messages.map((_, index) => index).reverse();
  const current = order.find(index => messages[index].role === 'user'
    && messages[index].images?.some(image => ids.has(image.id)));
  const currentImages = current === undefined ? [] : messages[current].images!.filter(image => ids.has(image.id));
  if (currentImages.length !== input.imageIds.length) {
    throw frameworkError({ code: 'MODEL_INPUT_IMAGES_MISSING', kind: 'not_found',
      message: '本轮有图片无法读取，请检查原消息后重新添加。', source: 'model-request.images', retryable: false });
  }
  const included = Math.min(currentImages.length, input.limit);
  const omitted = currentImages.length - included;
  if (omitted && (input.requireAll || included === 0)) {
    input.onOmission({ included: 0, omitted: currentImages.length });
    throw frameworkError({ code: 'MODEL_REQUIRED_IMAGES_NOT_SENT', kind: 'validation',
      message: `本轮需要 ${currentImages.length} 张图片，当前可送入 ${input.limit} 张。请重新添加图片或切换模型。`,
      source: 'model-request.images', retryable: false });
  }

  const selected = new Map<number, ProviderImage[]>();
  if (current !== undefined) selected.set(current, currentImages.slice(0, included));
  const seen = new Set(input.imageIds);
  // Fresh tool results take precedence over optional attachments from earlier turns.
  const reservedForTools = Math.min(input.limit - included, freshToolImages);
  let remaining = input.limit - included - reservedForTools;
  for (const index of order) {
    if (index === current || messages[index].role !== 'user') continue;
    for (const image of messages[index].images ?? []) {
      if (remaining === 0) break;
      if (seen.has(image.id)) continue;
      seen.add(image.id);
      const group = selected.get(index) ?? [];
      group.push(image);
      selected.set(index, group);
      remaining--;
    }
  }
  return {
    messages: messages.map((message, index) => message.images?.length
      ? { ...message, images: selected.get(index) } : message),
    toolImageLimit: remaining + reservedForTools,
    omission: omitted ? { included, omitted } : undefined,
  };
}
