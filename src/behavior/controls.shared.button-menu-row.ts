import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';

export type BehaviorProps = {
  /** The person wants what the row says. A row that asks first says so at the second press. */
  onRun: () => void;
};

// The row is built for both platforms, so this names only what it reads. The built row checks what it gets back.
export function useBehavior({ confirm = false, behavior }: { confirm?: boolean; behavior: BehaviorProps }) {
  // The row that asks "Are you sure?", or nothing.
  const [asking, setAsking] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!asking) return;
    const listening = new AbortController();
    const on = { capture: true, signal: listening.signal };
    // Another row, or a place outside the menu.
    const cancel = ({ target }: Event) => {
      if (!(target instanceof Element)) return;
      const row = target.closest('[role=menuitem]');
      if (row ? row !== asking : !asking.closest('[role=menu]')?.contains(target)) setAsking(null);
    };
    for (const press of ['pointerdown', 'click']) window.addEventListener(press, cancel, on);
    // A menu can give the keyboard to the row under the mouse. Only a key that moves it counts.
    let key = false;
    let moved: FocusEvent | undefined;
    window.addEventListener('keydown', (event) => {
      key = true;
      // The menu can hear the key first, and has moved the keyboard already.
      if (moved && moved.timeStamp >= event.timeStamp) cancel(moved);
    }, on);
    window.addEventListener('keyup', () => { key = false; }, on);
    window.addEventListener('focusin', (event) => {
      moved = event;
      if (key) cancel(event);
    }, on);
    return () => listening.abort();
  }, [asking]);

  const onClick = ({ currentTarget, detail }: MouseEvent<HTMLElement>) => {
    if (confirm && !asking) return setAsking(currentTarget);
    // The second click of a double-click is no answer: nobody read the question yet.
    if (confirm && detail > 1) return;
    setAsking(null);
    behavior.onRun();
  };
  // The same for a key that stays down.
  const onKeyDown = (event: KeyboardEvent) => { if (confirm && event.repeat) event.preventDefault(); };
  return { parts: { root: { onClick, onKeyDown } }, state: { confirming: confirm && asking !== null } };
}
