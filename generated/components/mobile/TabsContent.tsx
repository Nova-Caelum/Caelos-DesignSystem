// Written by the engine from recipes/patterns.shared.TabsContent.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef, ReactNode } from 'react';
import './TabsContent.css';

type Own = {
  body: ReactNode[];
  'aria-labelledby': string;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type TabsContentProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** The panel that holds the content of the selected tab. */
export function TabsContent(props: TabsContentProps) {
  return <TabsContentPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function TabsContentPart(props: TabsContentProps & { held?: string }) {
  const { body, 'aria-labelledby': ariaLabelledby, held, ...rest } = props;
  return (
    <div
      aria-labelledby={ariaLabelledby}
      role="tabpanel"
      {...rest}
      className={held ? `caelos-mobile-tabs-content ${held}` : 'caelos-mobile-tabs-content'}
    >
      {body}
    </div>
  );
}
