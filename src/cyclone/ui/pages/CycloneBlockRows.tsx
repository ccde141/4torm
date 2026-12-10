import ToolCallMessage from '../../../components/chat/ToolCallMessage';
import DelegateCard from '../../../components/chat/DelegateCard';
import ContactCard from './ContactCard';
import CycloneToolActivityList from './CycloneToolActivityList';
import CycloneSystemToolCard from './CycloneSystemToolCard';
import { isCycloneSystemTool } from './cyclone-system-tool';
import type { SeatWorkBlock } from './seat-turn-projection';
import type { CycloneDispatch } from './dispatch-timeline';
import type { ToolMediaScope } from '../../../engine/tool-media';

function BlockRow({ block, dispatches, mediaScope }: {
  block: SeatWorkBlock;
  dispatches: CycloneDispatch[];
  mediaScope?: ToolMediaScope;
}) {
  if (block.kind === 'tool') {
    if (isCycloneSystemTool(block.tool)) {
      return <CycloneSystemToolCard block={block} dispatches={dispatches} />;
    }
    return <ToolCallMessage mediaScope={mediaScope} trackEdgeDistance toolCall={{
      toolName: block.tool, params: block.args, result: block.result, toolImages: block.toolImages, status: block.status,
    }} />;
  }
  if (block.kind === 'delegate') {
    return <DelegateCard mediaScope={mediaScope} trackEdgeDistance toolCall={{
      toolName: 'delegate', params: { task: block.task }, result: block.summary,
      status: block.status, steps: block.steps as any,
    }} content={block.content} />;
  }
  return <ContactCard data={block} />;
}

export function BlockRows({ blocks, prefix, dispatches, mediaScope }: {
  blocks: SeatWorkBlock[];
  prefix: string;
  dispatches: CycloneDispatch[];
  mediaScope?: ToolMediaScope;
}) {
  const items = blocks.map(block => ({
    block,
    tool: block.kind === 'tool' ? block.tool : block.kind,
    status: 'status' in block ? block.status : undefined,
    args: block.kind === 'tool' ? block.args : undefined,
  }));
  return (
    <CycloneToolActivityList items={items} renderItem={(item, index) => (
      <BlockRow key={`${prefix}-${index}`} block={item.block} dispatches={dispatches} mediaScope={mediaScope} />
    )} />
  );
}
