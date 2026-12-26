import { useEffect, useState } from 'react';
import type { AlertPermissionBehavior, AlertPermissionProps } from '../../generated/components/desktop/AlertPermission';
import { moveKeyboard, useField, type MessageBox } from './message-box';

export type BehaviorProps = {
  /** The person's answer. It comes once. */
  onAnswer: (answer: 'deny' | 'allow') => void;
  /** A clarifying question that the person sent. The request stays open. */
  onClarify: (question: string) => void;
  messageBox: MessageBox;
};

export function useBehavior({ behavior: { onAnswer, onClarify, messageBox } }: AlertPermissionProps): AlertPermissionBehavior {
  const [closed, setClosed] = useState(false);
  const field = useField((question) => {
    onClarify(question);
    moveKeyboard(messageBox);
  });
  const finish = (answer: 'deny' | 'allow') => {
    setClosed(true);
    onAnswer(answer);
    moveKeyboard(messageBox);
  };

  // Command+Enter and Control+Enter, before anything on the page hears them: the message box would send the words in it.
  useEffect(() => {
    if (closed || field.open) return;
    const press = (event: KeyboardEvent) => {
      const allows = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
      // A key that was down before the card came is not an answer.
      if (!allows || event.repeat) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish('allow');
    };
    window.addEventListener('keydown', press, true);
    return () => window.removeEventListener('keydown', press, true);
  });

  return {
    parts: {
      root: { hidden: closed },
      deny: { onClick: () => finish('deny') },
      clarify: { 'aria-expanded': field.open, onClick: field.begin },
      allow: {
        onClick: () => finish('allow'),
        // The browser makes a click of these keys. Only the shortcut allows from the keyboard.
        onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') event.preventDefault(); },
      },
      input: field.input,
    },
  };
}
