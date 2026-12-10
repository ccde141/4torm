import { CompactionHistory } from '../../components/common/CompactionHistory';
import type { TradewindMessageMotion } from './chat/useTradewindMessageEntrance';

export function CompactedHistory({ content, handoff = false, motion }: {
  content: string; handoff?: boolean; motion?: TradewindMessageMotion;
}) {
  return <CompactionHistory content={content} handoff={handoff} {...motion} />;
}
