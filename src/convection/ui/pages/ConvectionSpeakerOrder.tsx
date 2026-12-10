import type { Agent } from '../../../types';
import { ConvectionSeatTrack } from './ConvectionSeatTrack';

interface SpeakerOrderProps {
  ids: string[];
  agents: Agent[];
  disabled: boolean;
  onMove(from: number, to: number): void;
  onRemove(id: string): void;
}

export default function ConvectionSpeakerOrder({ ids, agents, disabled, onMove, onRemove }: SpeakerOrderProps) {
  return <ConvectionSeatTrack seats={ids.map(agentId => ({ agentId }))}
    agents={agents} disabled={disabled} onMove={onMove} onRemove={onRemove} />;
}
