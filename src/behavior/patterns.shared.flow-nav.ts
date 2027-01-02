import { useState, type CSSProperties } from 'react';
import type { FlowNavBehavior, FlowNavProps } from '../../generated/components/mobile/FlowNav';

export type BehaviorProps = {
  current: string;
  inert?: boolean;
  keyboardUp?: boolean;
  safeArea?: number;
};

export function useBehavior({ behavior, item, variant, size }: FlowNavProps): FlowNavBehavior {
  const current = behavior?.current;
  const safeArea = behavior?.safeArea;
  const [status, setStatus] = useState({ current, announcement: '' });

  // Render the announcement in the same commit as the new current-page attribute.
  if (status.current !== current) {
    const control = item.find(({ control }) => control.selected)?.control;
    setStatus({ current, announcement: control?.['aria-label'] ?? '' });
  }

  return {
    parts: {
      header: { 'aria-label': 'Flows', inert: behavior?.inert === true, hidden: behavior?.keyboardUp === true },
      spacer: {
        style: typeof safeArea === 'number' ? { '--host-safe-area': `${safeArea}px` } as CSSProperties : undefined,
      },
      status: { children: status.announcement },
      control: () => ({ variant, size }),
    },
  };
}
