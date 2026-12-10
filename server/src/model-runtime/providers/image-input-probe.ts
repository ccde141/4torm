import { isRecord } from '../config/provider-config-error.js';

// Valid synthetic 32×32 RGB PNG. The response is checked for protocol output only.
export const IMAGE_INPUT_SAMPLE = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAANklEQVRIie3WuQkAQAwDwem/aV0VhgsWnAuMnjVOTwJ6kVy0gqaqWG2qwVmTKaoQeAkdfU3XDzLD/C7nwdQVAAAAAElFTkSuQmCC';

export function hasImageInputProbeOutput(value: Record<string, unknown>, anthropic: boolean): boolean {
  if (anthropic) return Array.isArray(value.content) && hasContent(value.content);
  return Array.isArray(value.choices) && value.choices.some(choice => {
    if (!isRecord(choice) || !isRecord(choice.message)) return false;
    const message = choice.message;
    return hasContent(message.content) || [message.reasoning_content, message.reasoning, message.thinking, message.refusal].some(hasText)
      || (Array.isArray(message.reasoning_details) && message.reasoning_details.some(isRecord));
  });
}

function hasContent(content: unknown): boolean {
  return hasText(content) || (Array.isArray(content) && content.some(block => isRecord(block)
    && (hasText(block.text) || hasText(block.thinking) || (block.type === 'redacted_thinking' && hasText(block.data)))));
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
