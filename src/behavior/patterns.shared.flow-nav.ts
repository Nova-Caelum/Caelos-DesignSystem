import type { CSSProperties } from 'react';
import type { FlowNavBehavior, FlowNavProps } from '../../generated/components/mobile/FlowNav';

export type BehaviorProps = {
  inert?: boolean;
  keyboardUp?: boolean;
  safeArea?: number;
};

export function useBehavior({ behavior, variant, size }: FlowNavProps): FlowNavBehavior {
  const safeArea = behavior?.safeArea;

  return {
    parts: {
      root: { 'aria-label': 'Flows', inert: behavior?.inert === true, hidden: behavior?.keyboardUp === true },
      spacer: {
        style: typeof safeArea === 'number' ? { '--host-safe-area': `${safeArea}px` } as CSSProperties : undefined,
      },
      control: () => ({ variant, size }),
    },
  };
}
