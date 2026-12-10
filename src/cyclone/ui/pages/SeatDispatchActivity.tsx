import { useLocale } from '../../../i18n/LocaleContext';
import type { CycloneDispatch } from './dispatch-timeline';
import { formatSeatDispatchActivity, formatSeatDispatchOrigin } from './seat-dispatch-activity';
import CycloneStreamFeedback from './CycloneStreamFeedback';
import { dispatchStreamFeedback } from './cyclone-stream-feedback';

export default function SeatDispatchActivity({ item, showInput = true }: {
  item: CycloneDispatch; showInput?: boolean;
}) {
  const { t } = useLocale();
  const activity = formatSeatDispatchActivity(item, t);
  const feedback = dispatchStreamFeedback(item);
  const origin = formatSeatDispatchOrigin(item, t);
  return (
    <>
      {showInput && <div data-cyclone-message={`dispatch-input/${item.id}`} className="chat__message chat__message--user">
        <div className="chat__bubble">
          <div className="md-bubble" style={{ whiteSpace: 'pre-wrap' }}>
            <strong>{t('cyclone.dispatch.incomingTask', { origin, seat: item.sourceSeatTitle })}</strong>
            {'\n\n'}{item.task}
          </div>
        </div>
      </div>}
      {feedback ? <CycloneStreamFeedback status={feedback} className="cyclone-stream-phase" floating />
        : <CycloneStreamFeedback label={activity.label} target={activity.target} floating />}
    </>
  );
}
