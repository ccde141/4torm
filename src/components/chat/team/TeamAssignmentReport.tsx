import { useId, useState } from 'react';
import { renderTextWithCode } from '../../../engine/markdown';
import BoundedText from '../../../engine/text-display/BoundedText';
import { useProcessFade } from '../useProcessFade';
import type { en } from './messages';
import type { TeamReport } from './types';

export function TeamAssignmentReport({ report, preview, truncated, w, active }: {
  report?: TeamReport; preview?: string; truncated: boolean; w: typeof en; active: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const { viewport, content } = useProcessFade(active, expanded);
  const label = report?.content ? w.reports : w.reportPreview;
  return <div className="session-team-record__preview">
    <div className="session-team-record__preview-head">
      <button type="button" className="work-control" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        {expanded ? w.limitHeight : w.fullHeight}
      </button>
    </div>
    <div className="session-team-record__viewport" id={id} ref={viewport}
      data-expanded={expanded} role="region" aria-label={label} tabIndex={expanded ? undefined : 0}>
      <div ref={content}>
        {report?.content ? <div className="session-team-markdown">{renderTextWithCode(report.content)}</div>
          : <p><BoundedText text={preview ?? ''} /></p>}
        {report?.review?.reason &&
          <p className="session-team-record__verdict">{w.review} · <BoundedText text={report.review.reason} /></p>}
      </div>
    </div>
    {report?.content && truncated && <small>{w.partial}</small>}
  </div>;
}
