export const IMAGE_INPUT_CHECK_METHOD = 'image-input-v1';

export type ImageInputEvidence = 'accepted' | 'unsupported';

export interface VisionProbeResult {
  status: ImageInputEvidence | 'inconclusive';
  error?: string;
  persisted?: boolean;
}

export function readImageInputEvidence(probe?: { status?: unknown; method?: unknown }): ImageInputEvidence | undefined {
  if (probe?.status === 'accepted' || probe?.status === 'supported') return 'accepted';
  // The old probe could record a rejected format as a rejection of all images.
  if (probe?.status === 'unsupported' && probe.method === IMAGE_INPUT_CHECK_METHOD) return 'unsupported';
}
