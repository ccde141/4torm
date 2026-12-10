import { backendFetch, backendUrl } from '../../lib/backend-client';
import type { ImageAttachment } from '../../types';
import { MAX_MESSAGE_IMAGES } from '../../../server/src/shared/monsoon-attachments.js';

export { MAX_MESSAGE_IMAGES };
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const IMAGE_SELECTION_LIMIT_MESSAGE = `单条消息最多添加 ${MAX_MESSAGE_IMAGES} 张图片`;
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const SUPPORTED = new Set(IMAGE_ACCEPT.split(','));

export interface UploadedImageDraft {
  key: string;
  name: string;
  mimeType: string;
  size: number;
  dataUrl: string;
}

export interface RetainedImageDraft extends ImageAttachment {
  key: string;
  source: { agentId: string; sessionId: string };
}

export type ImageDraft = UploadedImageDraft | RetainedImageDraft;

export function validateImageSelection(
  file: Pick<File, 'type' | 'size'>,
  currentCount: number,
): string | undefined {
  if (currentCount >= MAX_MESSAGE_IMAGES) return IMAGE_SELECTION_LIMIT_MESSAGE;
  if (!SUPPORTED.has(file.type)) return '仅支持 PNG、JPEG、WebP 和 GIF 图片';
  if (file.size > MAX_IMAGE_BYTES) return '单张图片不能超过 8 MB';
  if (file.size === 0) return '不能添加空图片';
  return undefined;
}

export async function createImageDraft(file: File, currentCount: number): Promise<UploadedImageDraft> {
  const error = validateImageSelection(file, currentCount);
  if (error) throw new Error(error);
  const dataUrl = await readAsDataUrl(file);
  return {
    key: crypto.randomUUID(), name: file.name || 'image',
    mimeType: file.type, size: file.size, dataUrl,
  };
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取图片：${file.name}`));
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error(`无法读取图片：${file.name}`));
    reader.readAsDataURL(file);
  });
}

export async function uploadImageDraft(
  agentId: string,
  sessionId: string,
  draft: UploadedImageDraft,
): Promise<ImageAttachment> {
  const response = await backendFetch('/api/conversation/attachments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentId, sessionId, name: draft.name,
      mimeType: draft.mimeType, dataUrl: draft.dataUrl,
    }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body?.error || `图片上传失败（HTTP ${response.status}）`);
  }
  return response.json();
}

export async function deleteConversationAttachment(
  agentId: string,
  sessionId: string,
  attachmentId: string,
  request: typeof fetch = backendFetch,
): Promise<void> {
  const response = await request(attachmentUrl(agentId, sessionId, attachmentId), { method: 'DELETE' });
  if (!response.ok) throw new Error(`附件清理失败（HTTP ${response.status}）`);
}

export function attachmentUrl(agentId: string, sessionId: string, attachmentId: string): string {
  return backendUrl(`/api/conversation/attachments/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${encodeURIComponent(attachmentId)}`);
}

export function attachmentPreviewUrl(agentId: string, sessionId: string, attachmentId: string): string {
  return `${attachmentUrl(agentId, sessionId, attachmentId)}?preview=1`;
}

export async function deleteConversationImages(agentId: string, sessionId: string): Promise<void> {
  const response = await backendFetch(
    `/api/conversation/attachments/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  );
  if (!response.ok) throw new Error(`会话附件清理失败（HTTP ${response.status}）`);
}
