// Written by the engine from recipes/controls.shared.button-menu-row.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/controls.shared.button-menu-row';
import { IconPart, type IconProps } from './Icon';
import './ButtonMenuRow.css';

// One plain word fills the one thing that Icon must have.
type IconOrWord = IconProps | Extract<IconProps['glyph'], string>;
const asIcon = (given: IconOrWord): IconProps => (typeof given === 'string' ? { glyph: given } : given);

type Own = {
  icon: IconOrWord;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  size?: 'compact' | 'default' | 'comfortable' | 'desktop';
  confirm?: boolean;
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML' | 'type';
export type ButtonMenuRowProps = Own & Omit<ComponentPropsWithRef<'button'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/controls.shared.button-menu-row.ts gives back: attributes and handlers for each part, and the states that only code knows. */
export type ButtonMenuRowBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'button'>;
    icon?: Partial<IconProps>;
    label?: ComponentPropsWithRef<'span'>;
    checkmark?: Partial<IconProps>;
  };
  state: { confirming?: boolean };
};

/** One row in a menu, such as Rename. A small picture, then the words, on the left. It has no box. Under the mouse it turns blue on a soft blue highlight. In the small desktop size its words stay cream. A check mark shows on the right of the row that is chosen. */
export function ButtonMenuRow(props: ButtonMenuRowProps) {
  return <ButtonMenuRowPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function ButtonMenuRowPart(props: ButtonMenuRowProps & { held?: string }) {
  const { icon, label, selected = false, disabled = false, size = 'default', confirm = false, behavior, held, ...rest } = props;
  const { parts, state }: ButtonMenuRowBehavior = useBehavior(props);
  return (
    <button
      role="menuitem"
      aria-disabled={disabled}
      {...rest}
      {...parts.root}
      type="button"
      disabled={disabled}
      className={held ? `caelos-desktop-button-menu-row ${held}` : 'caelos-desktop-button-menu-row'}
      data-selected={selected || undefined}
      data-size={size}
      data-confirm={confirm || undefined}
      data-confirming={state.confirming || undefined}
    >
      <IconPart
        {...asIcon(icon)}
        size={size === 'comfortable' ? 'comfortable' : size === 'compact' ? 'compact' : asIcon(icon).size}
        {...parts.icon}
        held="caelos-desktop-button-menu-row__icon"
      />
      <span {...parts.label} className="caelos-desktop-button-menu-row__label">
        {state.confirming ? 'Are you sure?' : label}
      </span>
      {selected ? (
        <IconPart
          glyph="Check"
          size={size === 'comfortable' ? 'comfortable' : size === 'compact' ? 'compact' : undefined}
          {...parts.checkmark}
          held="caelos-desktop-button-menu-row__checkmark"
        />
      ) : null}
    </button>
  );
}
