// Written by the engine from recipes/patterns.shared.ProofPanel.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef, ReactNode } from 'react';
import './ProofPanel.css';

type Own = {
  body: ReactNode[];
  'aria-labelledby': string;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type ProofPanelProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** The panel that holds the content of the selected tab. */
export function ProofPanel(props: ProofPanelProps) {
  return <ProofPanelPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function ProofPanelPart(props: ProofPanelProps & { held?: string }) {
  const { body, 'aria-labelledby': ariaLabelledby, held, ...rest } = props;
  return (
    <div
      aria-labelledby={ariaLabelledby}
      role="tabpanel"
      {...rest}
      className={held ? `caelos-mobile-proof-panel ${held}` : 'caelos-mobile-proof-panel'}
    >
      {body}
    </div>
  );
}
