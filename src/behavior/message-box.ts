// What the Alerts share: the message box of the app, a reply that a person writes there, and where the keyboard goes.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** The app owns the message box. This is what a card may do with it. */
export type MessageBox = {
  read: () => string;
  /**
   * A card also writes when the app takes it away, to bring the draft back. The box can go away at the same moment,
   * so keep the words outside of its element.
   */
  write: (words: string) => void;
  /** The keyboard goes to the box, at the end of the words. */
  focus: () => void;
  /**
   * The box asks `listener` before each send. True: the card has dealt with these words, so the box sends
   * nothing and keeps what is in it. Gives back the function that stops the listening.
   */
  onSend: (listener: (words: string) => boolean) => () => void;
};

// The usual time of a double-click. The browser counts the presses of the mouse itself, but not those of a key.
const TWICE = 500;
const MODIFIERS = ['Meta', 'Control', 'Shift', 'Alt'];

/**
 * The keyboard goes to `place`, because of a press on something else. The rest of that press does nothing: the second
 * click of a double-click, a key pressed twice, a key that stays down. It would land on what is there now.
 */
export function moveKeyboard(place: { focus: () => void }) {
  const byMouse = window.event instanceof MouseEvent && window.event.detail > 0;
  place.focus();
  const moved = performance.now();
  const listening = new AbortController();
  const hear = (event: KeyboardEvent | MouseEvent) => {
    if ('key' in event && MODIFIERS.includes(event.key)) return;
    // Enter and the space bar press a button. Any other key, and any key after a press of the mouse, is a person who writes.
    const rest = 'key' in event
      ? !byMouse && ['Enter', ' '].includes(event.key) && (event.repeat || event.timeStamp - moved < TWICE)
      : event.detail > 1;
    if (!rest) return listening.abort();
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const name of ['mousedown', 'mouseup', 'click', 'dblclick', 'keydown'] as const) {
    window.addEventListener(name, hear, { capture: true, signal: listening.signal });
  }
}

/**
 * A reply in the message box. `begin` puts the draft away and writes `start` there, or the words that it gets.
 * `leave` brings the draft back, and so does the app when it takes the card away. `onReply` gets what a person sends,
 * without `start`, when there is any.
 */
export function useReply(messageBox: MessageBox, start: string, onReply: (words: string) => void) {
  const [writing, setWriting] = useState(false);
  // The words that were put away. Null when nothing is away.
  const draft = useRef<string | null>(null);
  const box = useRef(messageBox);
  useLayoutEffect(() => { box.current = messageBox; });
  const begin = (words?: string) => {
    if (draft.current === null) {
      draft.current = messageBox.read();
      messageBox.write(words || `${start} `);
      setWriting(true);
    }
    moveKeyboard(messageBox);
  };
  const leave = () => {
    if (draft.current === null) return;
    box.current.write(draft.current);
    draft.current = null;
    setWriting(false);
  };
  useLayoutEffect(() => leave, []);
  useEffect(() => messageBox.onSend((words) => {
    if (draft.current === null) return false;
    const reply = words.replace(start, '').trim();
    if (reply) {
      onReply(reply);
      leave();
    }
    moveKeyboard(messageBox);
    return true;
  }));
  return { writing, begin, leave };
}
