import { createHash } from 'node:crypto';
import type { ContextMessage } from '../types.js';
import { MAX_MESSAGE_IMAGES } from '../../../shared/monsoon-attachments.js';
import { selectModelImages, type ModelImageInput, type ModelImageOmission } from './image-input.js';
import { countFreshToolImages, prepareToolImageContext } from './tool-image-context.js';
import { placeFrameworkReferences } from './reference-placement.js';

type ImageOptions = Parameters<typeof prepareToolImageContext>[1] & { imageInput?: ModelImageInput };

export async function projectRequestImages(messages: ContextMessage[], options: ImageOptions) {
  const selected = options.imageInput && selectModelImages(messages, options.imageInput,
    options.vision === 'unsupported' ? 0 : countFreshToolImages(messages));
  return { messages: await prepareToolImageContext(selected?.messages ?? messages, {
    ...options, maxImages: selected?.toolImageLimit ?? options.maxImages,
  }), omission: selected?.omission };
}

interface PublishedPrefix {
  scope: string;
  length: number;
  digest: string;
  messages: ContextMessage[];
  images: number;
  omission?: ModelImageOmission;
}

/** One conversation run. Only a settled provider response publishes the proposed projection. */
export class PublishedRequestHistory {
  private prefix?: PublishedPrefix;

  async prepare(messagesIn: ContextMessage[], scope: string, options: ImageOptions) {
    const previous = this.prefix;
    const source = messagesIn.slice();
    const length = source.length;
    const hash = createHash('sha256');
    const boundary = previous && previous.scope === scope && length >= previous.length ? previous.length : 0;
    for (let i = 0; i < boundary; i++) hash.update(JSON.stringify(source[i]));
    const matches = previous && boundary === previous.length && previous.scope === scope
      && hash.copy().digest('hex') === previous.digest;
    for (let i = boundary; i < length; i++) hash.update(JSON.stringify(source[i]));
    const digest = hash.digest('hex');
    const tail = matches ? source.slice(boundary) : source;
    const limit = options.imageInput?.limit ?? MAX_MESSAGE_IMAGES;
    const newPixels = tail.reduce((count, message) => count + (message.images?.length ?? 0)
      + (options.vision === 'unsupported' ? 0 : message.toolImages?.length ?? 0), 0);
    // Re-plan when a new batch needs slots occupied by older pictures. The newest
    // read must still be visible, and required user attachments keep their priority.
    const append = matches && tail[0]?.role !== 'tool' && (newPixels === 0 || previous.images + newPixels <= limit);
    const imageInput = append && options.imageInput
      ? { ...options.imageInput, imageIds: [], limit: limit - previous.images } : options.imageInput;
    const projected = await projectRequestImages(append ? tail : source, { ...options, imageInput });
    const placed = placeFrameworkReferences(projected.messages).map(message =>
      message.placement ? { ...message, placement: undefined } : message);
    const messages = append ? [...previous.messages, ...placed] : placed;
    const omission = append ? previous.omission : projected.omission;
    const next = { scope, length, digest, messages, omission,
      images: messages.reduce((sum, message) => sum + (message.images?.length ?? 0), 0) };
    return { messages, omission, commit: () => {
      if (this.prefix === previous) this.prefix = next;
    } };
  }
}
