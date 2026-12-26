// Written by the engine from recipes/overlays.shared.alert-permission.yaml. Do not edit it: change the card.
'use client';

import { useId, type ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/overlays.shared.alert-permission';
import { ButtonPart, type ButtonProps } from './Button';
import { IconPart, type IconProps } from './Icon';
import { InputPart, type InputProps } from './Input';
import './AlertPermission.css';

type Own = {
  title: string;
  description?: string;
  command?: string;
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type AlertPermissionProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/overlays.shared.alert-permission.ts gives back: attributes and handlers for each part. */
export type AlertPermissionBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'div'>;
    header?: ComponentPropsWithRef<'div'>;
    icon?: Partial<IconProps>;
    title?: ComponentPropsWithRef<'div'>;
    tag?: ComponentPropsWithRef<'div'>;
    body?: ComponentPropsWithRef<'div'>;
    description?: ComponentPropsWithRef<'div'>;
    command?: ComponentPropsWithRef<'div'>;
    actions?: ComponentPropsWithRef<'div'>;
    deny?: Partial<ButtonProps>;
    clarify?: Partial<ButtonProps>;
    allow?: Partial<ButtonProps>;
    input?: Partial<InputProps>;
  };
};

/** The card that pops up above the message box when an agent needs your permission. It says what the agent wants to do, why, and the exact command. Below are three buttons, Deny, Clarify and Allow. It is dark with a warm amber glow. */
export function AlertPermission(props: AlertPermissionProps) {
  return <AlertPermissionPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function AlertPermissionPart(props: AlertPermissionProps & { held?: string }) {
  const { title, description, command, behavior, held, ...rest } = props;
  const id = useId();
  const { parts }: AlertPermissionBehavior = useBehavior(props);
  return (
    <div
      className={held ? `caelos-desktop-alert-permission--space ${held}` : 'caelos-desktop-alert-permission--space'}
    >
      <div
        role="dialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={description ? `${id}-description` : undefined}
        {...rest}
        {...parts.root}
        className="caelos-desktop-alert-permission"
      >
        <div {...parts.header} className="caelos-desktop-alert-permission__header">
          <IconPart glyph="KeyRound" {...parts.icon} held="caelos-desktop-alert-permission__icon" />
          <div id={`${id}-title`} {...parts.title} className="caelos-desktop-alert-permission__title">
            {title}
          </div>
          <div {...parts.tag} className="caelos-desktop-alert-permission__tag">
            Permission
          </div>
        </div>
        <div {...parts.body} className="caelos-desktop-alert-permission__body">
          {description ? (
            <div id={`${id}-description`} {...parts.description} className="caelos-desktop-alert-permission__description">
              {description}
            </div>
          ) : null}
          {command ? (
            <div {...parts.command} className="caelos-desktop-alert-permission__command">
              {command}
            </div>
          ) : null}
          <div {...parts.actions} className="caelos-desktop-alert-permission__actions">
            <ButtonPart
              label="Deny"
              variant="text"
              danger
              size="md"
              {...parts.deny}
              held="caelos-desktop-alert-permission__deny"
            />
            <ButtonPart
              label="Clarify"
              variant="tonal"
              size="md"
              aria-controls={`${id}-input`}
              {...parts.clarify}
              held="caelos-desktop-alert-permission__clarify"
            />
            <ButtonPart
              label="Allow"
              keyboardShortcut={['Command', 'CornerDownLeft']}
              variant="primary"
              size="md"
              {...parts.allow}
              held="caelos-desktop-alert-permission__allow"
            />
          </div>
          <InputPart
            id={`${id}-input`}
            label="Clarifying question"
            placeholder="Clarifying question"
            isLabelHidden
            {...parts.input}
            held="caelos-desktop-alert-permission__input"
          />
        </div>
      </div>
    </div>
  );
}
