export const MAX_MESSAGE_IMAGES = 16;

export interface MonsoonImageOmission {
  included: number;
  omitted: number;
  sourceMessageId?: string;
}
