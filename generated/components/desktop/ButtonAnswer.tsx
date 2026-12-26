// Written by the engine from recipes/controls.shared.button-answer.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { IconPart, type IconProps } from './Icon';
import './ButtonAnswer.css';

type Own = {
  label: string;
  selected?: boolean;
  disabled?: boolean;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML' | 'type';
export type ButtonAnswerProps = Own & Omit<ComponentPropsWithRef<'button'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** One answer to a question. A wide tonal Button with the words on the left. Long answers wrap to a second line. A check mark shows on the right of the answer you picked. */
export function ButtonAnswer(props: ButtonAnswerProps) {
  return <ButtonAnswerPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function ButtonAnswerPart(props: ButtonAnswerProps & { held?: string }) {
  const { label, selected = false, disabled = false, held, ...rest } = props;
  return (
    <button
      aria-pressed={selected}
      {...rest}
      type="button"
      disabled={disabled}
      className={held ? `caelos-desktop-button-answer ${held}` : 'caelos-desktop-button-answer'}
      data-selected={selected || undefined}
    >
      <span className="caelos-desktop-button-answer__label">
        {label}
      </span>
      {selected ? (
        <IconPart glyph="Check" held="caelos-desktop-button-answer__checkmark" />
      ) : null}
    </button>
  );
}
