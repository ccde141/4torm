import { formatStreamSeconds } from '../../lib/stream-feedback';
import type { Locale } from '../../i18n/locale';

export { getToolTarget } from '../../lib/stream-feedback';

export type StreamPhase = NonNullable<import('../../types').ChatMessage['streamingPhase']>;

export function formatStreamFacts(elapsed: number, argumentChars?: number, locale: Locale = 'zh-CN') {
  return {
    time: formatStreamSeconds(elapsed),
    size: argumentChars && Number.isFinite(argumentChars) && argumentChars > 0
      ? `${argumentChars >= 1024 ? `${(argumentChars / 1024).toFixed(1)}K` : argumentChars} ${locale === 'en-US' ? 'chars' : '字符'}`
      : undefined,
  };
}

export function formatStreamStatus(
  phase: StreamPhase,
  elapsed = 0,
  tool?: string,
  argumentChars?: number,
  locale: Locale = 'zh-CN',
): string {
  const facts = formatStreamFacts(elapsed, argumentChars, locale);
  const suffix = elapsed > 0 ? ` ${facts.time}` : '';
  const size = facts.size ? ` · ${facts.size}` : '';
  if (locale === 'en-US') {
    if (phase === 'memory-recalling') return `Agent is recalling memories${suffix}...`;
    if (phase === 'team-waiting') return `Waiting for team members${tool ? ` · ${tool}` : ''}${suffix}...`;
    if (phase === 'delegation-waiting') return `Waiting for delegation report${suffix}...`;
    if (phase === 'queued') return `Waiting for Agent availability${suffix}...`;
    if (phase === 'reasoning') return `Model is reasoning${suffix}...`;
    if (phase === 'model-output') return `Model is responding${suffix}...`;
    if (phase === 'tool-preparing') {
      return `Preparing${tool ? ` ${tool} ` : ' tool '}arguments${suffix}${size}...`;
    }
    if (phase === 'tool-exec') return `Running${tool ? ` ${tool}` : ' tool'}${suffix}...`;
    return `Waiting for model response${suffix}...`;
  }
  if (phase === 'memory-recalling') return `Agent 回忆中${suffix}...`;
  if (phase === 'queued') return `等待 Agent 空闲${suffix}...`;
  if (phase === 'team-waiting') return `等待团队成员${tool ? ` · ${tool}` : ''}${suffix}...`;
  if (phase === 'delegation-waiting') return `等待委托回报${suffix}...`;
  if (phase === 'reasoning') return `模型正在思考${suffix}...`;
  if (phase === 'model-output') return `模型正在生成${suffix}...`;
  if (phase === 'tool-preparing') {
    return `正在准备${tool ? ` ${tool} ` : '工具'}参数${suffix}${size}...`;
  }
  if (phase === 'tool-exec') return `正在执行${tool ? ` ${tool}` : '工具'}${suffix}...`;
  return `等待模型响应${suffix}...`;
}
