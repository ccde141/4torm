import ReasoningBlock from '../../../components/chat/ReasoningBlock';
import { renderTextWithCode } from '../../../engine/markdown';
import { formatTimestamp } from '../../../utils/time';
import { convectionReasoningProps } from './convection-message-map';
import { StreamCaret } from '../../../components/common/StreamGlyph';
import ConvectionStreamFeedback from './ConvectionStreamFeedback';
import type { ConvectionStreamState } from './convection-stream-feedback';
import './convection-chair-message.css';

interface ChairMessage {
  role: string;
  content: string;
  streaming?: boolean;
  reasoning?: string;
  waitingInfo?: { phase: 'llm-waiting' | 'tool-exec'; elapsed: number };
  streamFeedback?: ConvectionStreamState;
  timestamp?: string;
}

/** Private meeting messages keep their presentation within Convection. */
export default function ConvectionChairMessage({ message, messageId, suppressWaiting = false }: {
  message: ChairMessage; messageId: string; suppressWaiting?: boolean;
}) {
  const kind = message.role === 'user' ? 'user' : 'assistant';
  const feedback: ConvectionStreamState | undefined = !suppressWaiting && message.streaming && kind === 'assistant'
    ? message.streamFeedback ?? message.waitingInfo ?? { phase: message.content ? 'model-output' : message.reasoning ? 'reasoning' : 'llm-waiting' }
    : undefined;
  const reasoning = convectionReasoningProps(message.reasoning, feedback?.phase === 'reasoning');
  const separated = kind === 'assistant' && !!message.reasoning;
  const timestamp = message.timestamp && <div className="chat__timestamp" title={formatTimestamp(message.timestamp, true)}>
    {formatTimestamp(message.timestamp)}
  </div>;
  return <div className={`conv__chair-msg conv__chair-msg--${kind} convection-chair-turn`}>
    {feedback && !reasoning && !message.content ? <>
      <ConvectionStreamFeedback status={feedback} floating />
      {timestamp}
    </> : <div className={`conv__chair-bubble conv__chair-bubble--${kind}`}>
      {reasoning && <ReasoningBlock {...reasoning} preview trackEdgeDistance />}
      {feedback && <ConvectionStreamFeedback status={feedback} />}
      {message.content && (
        <div className={`convection-chair-turn__answer${separated ? ' convection-chair-turn__answer--separated' : ''}`}>
          {renderTextWithCode(message.content, messageId,
            kind === 'assistant' ? <StreamCaret active={feedback?.phase === 'model-output'} /> : undefined)}
        </div>
      )}
      {timestamp}
    </div>}
  </div>;
}
