// Written by the engine from recipes/patterns.shared.flow-nav.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/patterns.shared.flow-nav';
import { FlowNavButtonPart, type FlowNavButtonProps } from './FlowNavButton';
import './FlowNav.css';

type Own = {
  item: { control: FlowNavButtonProps }[];
  variant?: 'tonal' | 'overline';
  size?: 'compact' | 'default' | 'comfortable';
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type FlowNavProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/patterns.shared.flow-nav.ts gives back: attributes and handlers for each part. */
export type FlowNavBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'div'>;
    header?: ComponentPropsWithRef<'div'>;
    list?: ComponentPropsWithRef<'div'>;
    item?: (itemIndex: number) => ComponentPropsWithRef<'div'>;
    control?: (itemIndex: number) => Partial<FlowNavButtonProps>;
    spacer?: ComponentPropsWithRef<'div'>;
    status?: ComponentPropsWithRef<'div'>;
  };
};

/** The phone navigation bar with four places and two looks. */
export function FlowNav(props: FlowNavProps) {
  return <FlowNavPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function FlowNavPart(props: FlowNavProps & { held?: string }) {
  const { item, variant = 'tonal', size = 'default', behavior, held, ...rest } = props;
  const { parts }: FlowNavBehavior = useBehavior(props);
  return (
    <div
      {...rest}
      {...parts.root}
      className={held ? `caelos-mobile-flow-nav ${held}` : 'caelos-mobile-flow-nav'}
      data-variant={variant}
      data-size={size}
    >
      <div role="navigation" {...parts.header} className="caelos-mobile-flow-nav__header">
        <div role="list" {...parts.list} className="caelos-mobile-flow-nav__list">
          {item.map((itemItem, itemIndex) => (
            <div key={itemIndex} role="listitem" {...parts.item?.(itemIndex)} className="caelos-mobile-flow-nav__item">
              <FlowNavButtonPart {...itemItem.control} {...parts.control?.(itemIndex)} held="caelos-mobile-flow-nav__control" />
            </div>
          ))}
        </div>
        <div aria-hidden={true} {...parts.spacer} className="caelos-mobile-flow-nav__spacer" />
      </div>
      <div role="status" {...parts.status} className="caelos-mobile-flow-nav__status" />
    </div>
  );
}
