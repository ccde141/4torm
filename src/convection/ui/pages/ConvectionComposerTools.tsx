import type { ReactNode } from 'react';
import { ConvectionCommandsMenu } from './ConvectionCommandsMenu';
import { ConvectionPlanPopover, type PlanActions } from './ConvectionPlanPopover';
import { isConvectionCommandPrefix } from './useConvectionMeetingMenu';

interface Props extends PlanActions {
  input: string;
  planOpen: boolean;
  commandsOpen: boolean;
  onPlanOpenChange(value: boolean): void;
  onCommandsOpenChange(value: boolean): void;
  onCompact(): void;
  onReset(): void;
  children: ReactNode;
}
export function ConvectionComposerTools({ input, planOpen, commandsOpen, onPlanOpenChange,
  onCommandsOpenChange, onCompact, onReset, children, ...plan }: Props) {
  return <div className="monsoon-composer-tools monsoon-toolbar-actions conv-meeting__tools">
    <ConvectionPlanPopover {...plan} open={planOpen} onOpenChange={onPlanOpenChange} />
    <ConvectionCommandsMenu open={commandsOpen} onOpenChange={onCommandsOpenChange}
      blocked={plan.blocked || Boolean(plan.configurationPending)}
      typed={isConvectionCommandPrefix(input)} onCompact={onCompact} onReset={onReset} />
    <div className="conv-meeting__send">{children}</div>
  </div>;
}
