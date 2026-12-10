import BoundedText from '../../engine/text-display/BoundedText';
import { useProcessFade } from './useProcessFade';
import './process-scroll.css';

/** A bounded tool record whose surface stays in place as its text fades. */
export function ProcessScrollText({ label, text, maxHeight, surfaceClassName }: {
  label: string;
  text: string;
  maxHeight: number;
  surfaceClassName?: string;
}) {
  const { viewport, content } = useProcessFade<HTMLPreElement, HTMLSpanElement>(true, false, false, true);
  return <div className={surfaceClassName ? `process-scroll-text-surface ${surfaceClassName}` : 'process-scroll-text-surface'}>
    <pre ref={viewport} className="process-scroll-text process-scroll-edges" style={{ maxHeight }} tabIndex={0} role="region" aria-label={label}>
      <span ref={content}><BoundedText text={text} /></span>
    </pre>
  </div>;
}
