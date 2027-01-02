// Written by the engine from recipes/overlays.shared.contextMenu.yaml. Do not edit it: change the card.
'use client';

import type { ComponentPropsWithRef } from 'react';
import { useBehavior, type BehaviorProps } from '../../../src/behavior/overlays.shared.contextMenu';
import { ButtonMenuRowPart, type ButtonMenuRowProps } from './ButtonMenuRow';
import './ContextMenu.css';

type Own = {
  group: { row: ButtonMenuRowProps[] }[];
  'aria-label': string;
  behavior: BehaviorProps;
};
/** A different look is a rule on the card, so these are refused. */
type Refused = 'className' | 'style' | 'children' | 'dangerouslySetInnerHTML';
export type ContextMenuProps = Own & Omit<ComponentPropsWithRef<'div'>, keyof Own | Refused> & Partial<Record<Refused, never>>;

/** What src/behavior/overlays.shared.contextMenu.ts gives back: attributes and handlers for each part. */
export type ContextMenuBehavior = {
  parts: {
    root?: ComponentPropsWithRef<'div'>;
    group?: (groupIndex: number) => ComponentPropsWithRef<'div'>;
    separator?: (groupIndex: number) => ComponentPropsWithRef<'div'>;
    row?: (groupIndex: number, rowIndex: number) => Partial<ButtonMenuRowProps>;
  };
};

/** The menu that opens at the mouse when you right-click a task, a project or a chat on the desktop. It lists what you can do with it, such as Duplicate. It is a small panel of dark glass with round corners and a wide soft shadow. Thin lines split the rows into groups. */
export function ContextMenu(props: ContextMenuProps) {
  return <ContextMenuPart {...props} />;
}

/** For a card that holds this one: `held` is the class of its part. index.ts does not offer it. */
export function ContextMenuPart(props: ContextMenuProps & { held?: string }) {
  const { group, 'aria-label': ariaLabel, behavior, held, ...rest } = props;
  const { parts }: ContextMenuBehavior = useBehavior(props);
  return (
    <div
      aria-label={ariaLabel}
      role="menu"
      {...rest}
      {...parts.root}
      className={held ? `caelos-desktop-context-menu ${held}` : 'caelos-desktop-context-menu'}
    >
      {group.map((groupItem, groupIndex) => (
        <div
          key={groupIndex}
          data-first={groupIndex === 0 || undefined}
          role="group"
          {...parts.group?.(groupIndex)}
          className="caelos-desktop-context-menu__group"
        >
          <div role="separator" {...parts.separator?.(groupIndex)} className="caelos-desktop-context-menu__separator" />
          {groupItem.row.map((rowItem, rowIndex) => (
            <ButtonMenuRowPart
              key={rowIndex}
              {...rowItem}
              size="desktop"
              {...parts.row?.(groupIndex, rowIndex)}
              held="caelos-desktop-context-menu__row"
            />
          ))}
        </div>
      ))}
    </div>
  );
}
