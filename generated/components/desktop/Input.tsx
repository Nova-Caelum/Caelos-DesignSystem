// Written by the engine from recipes/controls.shared.input.yaml. Do not edit it: change the card.
'use client';

import { useId, type ComponentPropsWithRef } from 'react';
import './Input.css';

type Own = {
  label: string;
  placeholder?: string;
  description?: string;
  disabled?: boolean;
  isLabelHidden?: boolean;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML' | 'type';
export type InputProps = Own & Omit<ComponentPropsWithRef<'input'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** One line that a person types in. Its label is above it, or only a screen reader hears it. A description can be below it. Hover turns the words blue. While the keyboard is in it, the words are cream and the field glows. */
export function Input(props: InputProps) {
  return <InputPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function InputPart(props: InputProps & { held?: string }) {
  const { label, placeholder, description, disabled = false, isLabelHidden = false, held, ...rest } = props;
  const id = useId();
  return (
    <div
      hidden={rest.hidden}
      className={held ? `caelos-desktop-input ${held}` : 'caelos-desktop-input'}
      data-is-label-hidden={isLabelHidden || undefined}
    >
      <label id={`${id}-label`} htmlFor={rest.id ?? `${id}-input`} className="caelos-desktop-input__label">
        {label}
      </label>
      <div className="caelos-desktop-input__control">
        <input
          id={`${id}-input`}
          aria-labelledby={`${id}-label`}
          aria-describedby={description ? `${id}-description` : undefined}
          {...rest}
          type="text"
          disabled={disabled}
          placeholder={placeholder}
          className="caelos-desktop-input__input"
        />
      </div>
      {description ? (
        <div id={`${id}-description`} className="caelos-desktop-input__description">
          {description}
        </div>
      ) : null}
    </div>
  );
}
