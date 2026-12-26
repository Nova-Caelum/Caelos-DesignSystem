// What the Alerts share: the message box of the app, the text field that a button opens, and where the keyboard goes.
import { useLayoutEffect, useRef, useState, type KeyboardEvent as Press } from 'react';

/** The app owns the message box. A card sends the keyboard there, and never touches the words in it. */
export type MessageBox = {
  /** The keyboard goes to the box, at the end of the words. */
  focus: () => void;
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
 * The text field that a button of an Alert opens. `button` and `input` are what those two parts get, and `onSend` gets
 * the words that a person sends with Enter. `close` keeps the words in the field. `clear` takes them away too.
 */
export function useField(onSend: (words: string) => void) {
  // A new object for each press, so that a second press moves the keyboard again.
  const [field, setField] = useState({ open: false });
  const input = useRef<HTMLInputElement>(null);
  // The keyboard cannot go to a field that is not there, so it moves once the field is drawn.
  useLayoutEffect(() => { if (field.open) moveKeyboard(input.current!); }, [field]);
  const close = () => setField({ open: false });
  const clear = () => {
    input.current!.value = '';
    close();
  };
  const onKeyDown = (event: Press<HTMLInputElement>) => {
    // An input method ends a word with Enter too. Safari says so only by the key code.
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    // A form around the card must not hear it.
    event.preventDefault();
    const words = event.currentTarget.value.trim();
    if (!words || event.repeat || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    clear();
    onSend(words);
  };
  return {
    open: field.open, close, clear,
    button: { 'aria-expanded': field.open, onClick: () => setField({ open: true }) },
    input: { ref: input, hidden: !field.open, onKeyDown },
  };
}
