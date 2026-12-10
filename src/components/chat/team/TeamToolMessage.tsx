import BoundedText from '../../../engine/text-display/BoundedText';
import type { ChatMessage } from '../../../types';
import { useLocale } from '../../../i18n/LocaleContext';
import { formatTimestamp } from '../../../utils/time';
import { ProcessScrollText } from '../ProcessScrollText';
import './team.css';
const titles: Record<string, [string, string]> = {
  team_start: ['创建成员并派工', 'Create member and assign work'],
  team_create: ['创建团队成员', 'Create team member'], team_dispatch: ['向成员分配工作', 'Assign work'],
  team_read: ['查看团队成员进展', 'Check team member progress'], team_wait: ['等待成员进展', 'Wait for progress'],
  team_ack: ['确认已处理回报', 'Acknowledge reports'], team_review: ['记录回报判断', 'Review report'],
  team_dismiss: ['结束成员协作', 'Dismiss teammate'],
};
export function isTeamTool(name: string) { return Object.hasOwn(titles, name); }
export function TeamToolMessage({ toolCall, interrupted, actions, timestamp, trackEdgeDistance }: {
  toolCall: NonNullable<ChatMessage['toolCall']>; interrupted?: boolean; actions?: React.ReactNode; timestamp?: string;
  trackEdgeDistance?: boolean;
}) {
  const { locale, t } = useLocale();
  const english = locale === 'en-US';
  const running = toolCall.status === 'pending' || toolCall.status === 'running';
  const status = interrupted ? (english ? 'Stopped · no receipt' : '已停止 · 未收到回执')
    : toolCall.status === 'error' ? (english ? 'Operation failed' : '操作失败')
    : running ? (english ? 'In progress' : '正在处理') : (english ? 'Receipt received' : '已收到操作回执');
  const params = toolCall.params || {};
  const subject = [params.name, params.task, params.reason].find(value => typeof value === 'string' && value.trim());
  return <div className="chat__message chat__message--assistant chat__message--tool">
    <article className="team-tool-card">
      <header><strong>{titles[toolCall.toolName][english ? 1 : 0]}</strong><small>{status}</small></header>
      {typeof subject === 'string' && <p className="team-tool-subject"><BoundedText text={subject} /></p>}
      {toolCall.status === 'error' && <p role="alert"><BoundedText text={toolCall.result ?? ''} /></p>}
      <details><summary>{english ? 'Operation details' : '操作详情'} · {toolCall.toolName}</summary>
        <dl className="monsoon-dispatch-fields">
          <dt>{t('chat.tool.params')}</dt><dd>{trackEdgeDistance ? <ProcessScrollText label={t('chat.tool.params')}
            text={JSON.stringify(params, null, 2)} maxHeight={240} /> : <pre><BoundedText text={JSON.stringify(params, null, 2)} /></pre>}</dd>
          {toolCall.result && <><dt>{t('chat.tool.result')}</dt><dd>{trackEdgeDistance ? <ProcessScrollText label={t('chat.tool.result')}
            text={toolCall.result} maxHeight={240} /> : <pre><BoundedText text={toolCall.result} /></pre>}</dd></>}
        </dl>
      </details>
      {actions}{timestamp && <small>{formatTimestamp(timestamp)}</small>}
    </article>
  </div>;
}
