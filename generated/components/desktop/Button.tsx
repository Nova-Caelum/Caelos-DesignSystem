// Written by the engine from recipes/controls.shared.button.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { IconPart, type IconProps } from './Icon';
import './Button.css';

// One plain word fills the one thing that Icon must have.
type IconOrWord = IconProps | Extract<IconProps['glyph'], string>;
const asIcon = (given: IconOrWord): IconProps => (typeof given === 'string' ? { glyph: given } : given);

type Own = {
  label: string;
  icon?: IconOrWord;
  keyboardShortcut?: IconOrWord[];
  variant?: 'tonal' | 'primary' | 'text';
  size?: 'md' | 'lg';
  danger?: boolean;
  disabled?: boolean;
  success?: boolean;
  isLabelHidden?: boolean;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML' | 'type';
export type ButtonProps = Own & Omit<ComponentPropsWithRef<'button'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** The button a person presses to do one thing. A rounded box with short words in the middle. Primary is filled blue. Tonal has a soft violet-to-green wash. Text has no box. Danger is red, for Deny or Delete. */
export function Button(props: ButtonProps) {
  return <ButtonPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function ButtonPart(props: ButtonProps & { held?: string }) {
  const { label, icon, keyboardShortcut, variant = 'tonal', size = 'lg', danger = false, disabled = false, success = false, isLabelHidden = false, held, ...rest } = props;
  return (
    <button
      aria-label={success ? '✓ Success' : label}
      {...rest}
      type="button"
      disabled={disabled}
      className={held ? `caelos-desktop-button ${held}` : 'caelos-desktop-button'}
      data-variant={variant}
      data-size={size}
      data-danger={danger || undefined}
      data-success={success || undefined}
      data-is-label-hidden={isLabelHidden || undefined}
    >
      {icon ? (
        <IconPart {...asIcon(icon)} held="caelos-desktop-button__icon" />
      ) : null}
      <span className="caelos-desktop-button__label">
        {success ? '✓ Success' : label}
      </span>
      {keyboardShortcut?.length ? (
        <span className="caelos-desktop-button__keyboard-shortcut">
          {keyboardShortcut?.map((keyItem, keyIndex) => (
            <IconPart key={keyIndex} {...asIcon(keyItem)} held="caelos-desktop-button__key" />
          ))}
        </span>
      ) : null}
    </button>
  );
}
