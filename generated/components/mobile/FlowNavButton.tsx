// Written by the engine from recipes/controls.shared.flow-nav-button.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/controls.shared.flow-nav-button';
import { IconPart, type IconProps } from './Icon';
import './FlowNavButton.css';

// One plain word fills the one thing that Icon must have.
type IconOrWord = IconProps | Extract<IconProps['glyph'], string>;
const asIcon = (given: IconOrWord): IconProps => (typeof given === 'string' ? { glyph: given } : given);

type Own = {
  icon: IconOrWord;
  'aria-label': string;
  selected?: boolean;
  disabled?: boolean;
  variant?: 'tonal' | 'overline';
  size?: 'compact' | 'default' | 'comfortable';
  tone?: 'rest' | 'cloud';
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML' | 'type';
export type FlowNavButtonProps = Own & Omit<ComponentPropsWithRef<'button'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/controls.shared.flow-nav-button.ts gives back: attributes and handlers for each part. */
export type FlowNavButtonBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'button'>;
    indicator?: ComponentPropsWithRef<'span'>;
    icon?: Partial<IconProps>;
    selected?: ComponentPropsWithRef<'span'>;
  };
};

/** One destination in the phone navigation bar, with a picture and either a pill or a line for the current page. */
export function FlowNavButton(props: FlowNavButtonProps) {
  return <FlowNavButtonPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function FlowNavButtonPart(props: FlowNavButtonProps & { held?: string }) {
  const { icon, 'aria-label': ariaLabel, selected = false, disabled = false, variant = 'tonal', size = 'default', tone = 'rest', behavior, held, ...rest } = props;
  const { parts }: FlowNavButtonBehavior = useBehavior(props);
  return (
    <button
      aria-label={ariaLabel}
      aria-disabled={disabled}
      {...rest}
      {...parts.root}
      type="button"
      disabled={disabled}
      className={held ? `caelos-mobile-flow-nav-button ${held}` : 'caelos-mobile-flow-nav-button'}
      data-selected={selected || undefined}
      data-variant={variant}
      data-size={size}
      data-tone={tone}
    >
      <span aria-hidden={true} {...parts.indicator} className="caelos-mobile-flow-nav-button__indicator">
        <IconPart {...asIcon(icon)} size="comfortable" {...parts.icon} held="caelos-mobile-flow-nav-button__icon" />
      </span>
      {variant === 'overline' ? (
        <span aria-hidden={true} {...parts.selected} className="caelos-mobile-flow-nav-button__selected" />
      ) : null}
    </button>
  );
}
