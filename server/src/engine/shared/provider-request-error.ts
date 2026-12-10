import { frameworkError, FrameworkError } from './framework-error.js';

const SOURCE = 'llm-bridge';
const CONTEXT_CODES = new Set([
  'context_length_exceeded', 'max_context_length_exceeded', 'context_window_exceeded',
  'prompt_too_long', 'input_tokens_exceeded',
]);
const IMAGE_SIZE_CODES = new Set(['image_size_exceeded', 'image_too_large']);
const IMAGE_COUNT_DIAGNOSTICS = [
  /\b(?:at most|no more than|maximum(?:\s+of)?)\s+(\d+)\s+(?:input\s+)?images?\b/gi,
  /\b(?:maximum|max)(?:\s+allowed)?(?:\s+(?:number|count)\s+of)?\s+(?:input\s+)?(?:images|image inputs)(?:\s+per\s+(?:request|prompt|message))?\s*(?:is\s+|of\s+|[:=(]\s*)?(\d+)\b(?![.,]\d)/gi,
  /\b(?:image count limit|max(?:imum)? image count)\s*(?:is\s+|of\s+|[:=(]\s*)?(\d+)\b(?![.,]\d)/gi,
  /\b\d+\s+(?:input\s+)?images?\s*,?\s+(?:exceeding|exceeds)\s+(?:the\s+)?(?:allowed\s+)?maximum\s+of\s+(\d+)\b(?![.,]\d)/gi,
  /(?:最多(?:支持|允许)?|不超过|至多(?:支持|允许)?)\s*(\d+)\s*(?:张|幅|个)\s*(?:图片|图像)/g,
  /(?:图片|图像)(?:输入)?数量[^。；\n]{0,32}?(?:最多(?:为)?|至多|不得超过|上限(?:为|是)?)[：:\s]*(\d+)\b(?![.,]\d)/g,
];

/** Only an explicit input/context-capacity rejection permits compaction recovery. */
export function isProviderContextOverflow(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'data' in error
    && !!error.data && typeof error.data === 'object' && 'code' in error.data
    && error.data.code === 'MODEL_CONTEXT_LIMIT_EXCEEDED';
}

/** The count must come from an explicit provider image rejection, never a byte diagnostic. */
export function providerImageCountLimit(error: unknown): number | undefined {
  if (!(error instanceof FrameworkError) || error.data.code !== 'MODEL_IMAGE_LIMIT_EXCEEDED'
    || error.data.source !== SOURCE) return;
  const count = error.data.details?.maximumImageCount;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

export function isProviderImageInputRejection(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const detail = safeProviderDetail(body) || body;
  if (/\b(?:format|mime|encoding|base64|size|count|limit|resolution)\b|格式|编码|大小|数量|上限|分辨率/i.test(detail)) return false;
  return [
    /(?:does not|doesn't|cannot|can't) (?:support|accept|process) (?:any )?(?:images?|vision|multimodal)\b/i,
    /(?:images?(?: inputs?)?|vision input|multimodal requests?) (?:is|are) (?:not supported|unsupported)\b/i,
    /only (?:supports|accepts) text inputs?\b/i,
    /不支持(?:接收|处理)?(?:图片|图像|视觉|多模态)(?:输入)?/,
  ].some(pattern => pattern.test(detail));
}

export function providerResponseError(payload: unknown): FrameworkError | null {
  if (!payload || typeof payload !== 'object') return null;
  const value = payload as Record<string, unknown>;
  if (!value.error) return null;
  return providerHttpError(422, JSON.stringify(value));
}

export function providerHttpError(status: number, responseBody: string): FrameworkError {
  if ((status === 400 || status === 413 || status === 422) && isContextRejection(responseBody)) {
    return make('MODEL_CONTEXT_LIMIT_EXCEEDED', 'provider',
      `模型服务确认输入超过上下文容量${detailSuffix(responseBody)}`);
  }
  if ((status === 400 || status === 413 || status === 422) && isImageCapacityRejection(responseBody)) {
    const failure = make('MODEL_IMAGE_LIMIT_EXCEEDED', 'validation',
      `模型服务确认图片输入超过限制${detailSuffix(responseBody)}`);
    const maximumImageCount = explicitImageCountLimit(responseBody);
    if (maximumImageCount !== undefined) failure.data.details = { maximumImageCount };
    return failure;
  }
  if (isProviderImageInputRejection(status, responseBody)) {
    return make('MODEL_IMAGE_INPUT_UNSUPPORTED', 'validation',
      `模型服务明确拒绝图片输入${detailSuffix(responseBody)}`);
  }
  if (status === 401) {
    return make('MODEL_AUTH_FAILED', 'permission', `模型服务鉴权失败（HTTP ${status}），请检查 API Key`);
  }
  if (status === 403) {
    return make('MODEL_ACCESS_DENIED', 'permission', `模型服务拒绝访问（HTTP ${status}），请检查账号或模型权限`);
  }
  if (status === 404) {
    return make('MODEL_OR_ENDPOINT_NOT_FOUND', 'not_found', `模型或接口不存在（HTTP ${status}）`);
  }
  if (status === 429) {
    return make('MODEL_RATE_LIMITED', 'provider', `模型服务请求过于频繁（HTTP ${status}）`, true);
  }
  if (status === 400 || status === 422) {
    const detail = safeProviderDetail(responseBody);
    const suffix = detail ? `：${detail}` : '';
    return make('MODEL_REQUEST_REJECTED', 'validation', `模型服务拒绝请求（HTTP ${status}）${suffix}`);
  }
  if (status >= 500) {
    return make(`MODEL_PROVIDER_HTTP_${status}`, 'provider', `模型服务暂时不可用（HTTP ${status}）`, true);
  }
  return make(`MODEL_PROVIDER_HTTP_${status}`, 'provider', `模型服务请求失败（HTTP ${status}）`);
}

function isImageCapacityRejection(body: string): boolean {
  try {
    const parsed = JSON.parse(body);
    const code = parsed?.error?.code ?? parsed?.code;
    if (['too_many_images', 'image_limit_exceeded', 'image_count_exceeded', 'image_size_exceeded', 'image_too_large'].includes(code)) return true;
  } catch { /* Text diagnostics are checked below. */ }
  const detail = safeProviderDetail(body) || body;
  return /too many images|(?:image|images).{0,90}(?:limit|exceed|too (?:large|big)|maximum|max allowed)|(?:maximum|\bmax\b|at most|no more than).{0,30}(?:images|image inputs|image count)|(?:图片|图像).{0,50}(?:过多|超出|超过|上限|太大)/i.test(detail)
    && !/invalid (?:image|base64)|unsupported|not support|不支持|格式|编码/i.test(detail);
}

function explicitImageCountLimit(body: string): number | undefined {
  let message: unknown = body;
  try {
    const response = JSON.parse(body) as ProviderRejection | null;
    const code = typeof response?.error === 'object' && response.error !== null
      ? response.error.code ?? response.code : response?.code;
    if (typeof code === 'string' && IMAGE_SIZE_CODES.has(code)) return;
    message = providerDetail(response);
  } catch { /* A provider can report the rejection as plain text. */ }
  if (typeof message !== 'string') return;

  const counts = new Set<number>();
  for (const pattern of IMAGE_COUNT_DIAGNOSTICS) {
    for (const match of message.matchAll(pattern)) {
      const remainder = message.slice(match.index + match[0].length);
      if (/^\s*(?:[kmgt]?i?b\b|(?:kilo|mega|giga|tera)?bytes?\b|px\b|pixels?\b|tokens?\b|[x×]\s*\d)/i.test(remainder)) continue;
      const count = Number(match[1]);
      if (Number.isSafeInteger(count)) counts.add(count);
    }
  }
  return counts.size === 1 ? counts.values().next().value : undefined;
}

function isContextRejection(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    const error = parsed.error && typeof parsed.error === 'object'
      ? parsed.error as Record<string, unknown> : parsed;
    if ([error.code, error.type].some(code => typeof code === 'string'
      && CONTEXT_CODES.has(code.toLowerCase()))) return true;
  } catch { /* Non-JSON provider diagnostics are still matched against explicit capacity language. */ }
  const detail = safeProviderDetail(body) || body;
  return /maximum context length|context (?:length|window).*(?:exceed|too (?:long|large))|(?:exceed|longer than).*(?:context (?:length|window))|prompt is too long|input token(?:s)? (?:limit )?exceeded|输入.*(?:token|令牌).*超|上下文.*(?:超出|超过)/i.test(detail);
}

function detailSuffix(body: string): string {
  const detail = safeProviderDetail(body);
  return detail ? `：${detail}` : '';
}

export function providerNetworkError(error: unknown): FrameworkError {
  const code = networkCauseCode(error);
  const suffix = code ? `（${code}）` : '';
  return make('MODEL_PROVIDER_UNREACHABLE', 'provider', `无法连接模型服务${suffix}`, true, error);
}

/** A body reader can lose its socket after fetch has already returned headers. */
export function providerTransportError(error: unknown): unknown {
  if (error instanceof FrameworkError) return error;
  const code = networkCauseCode(error);
  return /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(code)
    ? providerNetworkError(error) : error;
}

function make(
  code: string,
  kind: 'validation' | 'not_found' | 'permission' | 'provider',
  message: string,
  retryable = false,
  cause?: unknown,
): FrameworkError {
  return frameworkError({ code, kind, message, source: SOURCE, retryable }, { cause });
}

type ProviderRejection = { error?: { message?: unknown; code?: unknown } | string; message?: unknown; code?: unknown };

function providerDetail(response: ProviderRejection | null): unknown {
  return typeof response?.error === 'object' && response.error !== null
    ? response.error.message : response?.message ?? response?.error;
}

function safeProviderDetail(body: string): string {
  try {
    const detail = providerDetail(JSON.parse(body) as ProviderRejection | null);
    return typeof detail === 'string' ? sanitize(detail) : '';
  } catch {
    return '';
  }
}

function sanitize(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[已隐藏]')
    .trim()
    .slice(0, 240);
}

function networkCauseCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const cause = (error as { cause?: unknown }).cause;
  if (!cause || typeof cause !== 'object') return '';
  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : '';
}
