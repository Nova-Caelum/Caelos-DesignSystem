import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import type { ContextMenuBehavior, ContextMenuProps } from '../../generated/components/desktop/ContextMenu';
import { moveKeyboard } from './message-box';

export type BehaviorProps = {
  /** Where the mouse is in the window. For the keyboard: the middle of the bottom edge of the control that it is on. */
  at: { x: number; y: number };
  /** The keyboard asked for the menu, so the first row is lit. */
  byKeyboard?: boolean;
  /** The menu is done. The app takes it away. */
  onClose: () => void;
};

// How far the menu stays from the mouse, and from the edge of the window.
const BESIDE = '--base-space-px-2';
const EDGE = '--base-space-px-12';
// In ms: letters that come faster than this are one word.
const WORD = 1000;
const ROW = '[role=menuitem]:not(:disabled)';

/** Right of the mouse, and down from it. Left of it or moved up where the window ends, and inside a window that is too narrow for both. */
function place(menu: HTMLElement, at: BehaviorProps['at']) {
  const { clientWidth, clientHeight } = document.documentElement;
  const [x, y] = [Math.min(at.x, clientWidth), Math.min(at.y, clientHeight)];
  const look = getComputedStyle(menu);
  const [beside, edge] = [BESIDE, EDGE].map((name) => parseFloat(look.getPropertyValue(name)));
  // As wide as its words, where it will be and not where it is now.
  Object.assign(menu.style, { width: 'max-content', maxWidth: `${clientWidth - edge - edge}px` });
  const { offsetWidth, offsetHeight } = menu;
  const toRight = x + beside + offsetWidth <= clientWidth - edge;
  const toLeft = x - beside - offsetWidth >= edge;
  const down = y + offsetHeight <= clientHeight - edge;
  Object.assign(menu.style, {
    left: toRight ? `${x + beside}px` : 'auto',
    right: toRight ? 'auto' : `${toLeft ? clientWidth - x + beside : edge}px`,
    top: down ? `${y}px` : 'auto',
    // A mouse that is nearer to the edge than that still touches the menu.
    bottom: down ? 'auto' : `${Math.min(edge, clientHeight - y)}px`,
  });
}

/** The mouse, the keyboard and a screen reader pass by everything beside the menu. Gives what undoes it. */
function stopPage(menu: HTMLElement) {
  const stopped: Element[] = [];
  for (let at: Element = menu; at !== document.body && at.parentElement; at = at.parentElement) {
    stopped.push(...[...at.parentElement.children].filter((beside) => beside !== at && !beside.hasAttribute('inert')));
  }
  for (const beside of stopped) beside.toggleAttribute('inert', true);
  return () => { for (const beside of stopped) beside.removeAttribute('inert'); };
}

/** The rest of a press that was for the menu: the page does not hear it. It ends with the click, or with the next thing that a person does. */
function stopPress() {
  const listening = new AbortController();
  const hear = (event: Event) => {
    if (['pointerdown', 'keydown'].includes(event.type)) return listening.abort();
    event.preventDefault();
    event.stopImmediatePropagation();
    if (['click', 'auxclick'].includes(event.type)) listening.abort();
  };
  for (const name of ['pointerdown', 'keydown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick']) {
    window.addEventListener(name, hear, { capture: true, signal: listening.signal });
  }
}

export function useBehavior({ group, behavior: { at, byKeyboard = false, onClose } }: ContextMenuProps): ContextMenuBehavior {
  const root = useRef<HTMLDivElement>(null);
  // Gives the page back, and then the keyboard. Nothing while the menu is on its way out: then no row runs any more.
  const leave = useRef<(() => () => void) | undefined>(undefined);
  const close = useEffectEvent(() => onClose());

  useLayoutEffect(() => {
    const menu = root.current!;
    const before = document.activeElement;
    const startPage = stopPage(menu);
    const listening = new AbortController();
    const on = { capture: true, signal: listening.signal };
    const back = () => {
      if (menu.contains(document.activeElement) && before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
    leave.current = () => {
      leave.current = undefined;
      listening.abort();
      keepDark(null);
      startPage();
      return back;
    };
    const shut = () => {
      const giveBack = leave.current?.();
      close();
      giveBack?.();
    };

    const rows = () => [...menu.querySelectorAll<HTMLElement>(ROW)];
    const under = ({ x, y }: BehaviorProps['at']) => {
      const found = document.elementFromPoint(x, y);
      const inside = menu.contains(found);
      return { inside, row: inside ? found!.closest<HTMLElement>(ROW) : null };
    };
    // The lit row is the one that has the keyboard. The mouse gives it to the row that it moves on. A row that comes
    // under a mouse that does not move stays dark: it lets the mouse through, until the mouse moves or is pressed.
    let mouse = at;
    let dark: HTMLElement | null = null;
    const keepDark = (row: HTMLElement | null) => {
      if (dark) dark.style.pointerEvents = '';
      dark = row === document.activeElement ? null : row;
      if (dark) dark.style.pointerEvents = 'none';
    };
    const useKeyboard = (to: HTMLElement) => {
      keepDark(null);
      to.focus();
      keepDark(under(mouse).row);
    };
    let lit: HTMLElement | null = null;
    const light = (row: HTMLElement | null) => {
      if (row) row.focus({ preventScroll: true });
      else if (lit) menu.focus({ preventScroll: true });
      lit = row;
    };
    window.addEventListener('pointerover', (event) => keepDark(under(event).row), on);
    window.addEventListener('pointermove', (event) => {
      if (event.x === mouse.x && event.y === mouse.y) return;
      mouse = { x: event.x, y: event.y };
      keepDark(null);
      const { row } = under(mouse);
      light(row);
    }, on);

    // The row that the press began on. The mouse button that goes up on another row runs that one.
    let pressed: HTMLElement | null = null;
    window.addEventListener('pointerdown', (event) => {
      const wasDark = dark;
      keepDark(null);
      const { inside, row } = under(event);
      // The browser did not see a press on a row that was dark, so it is no click.
      pressed = row === wasDark ? null : row;
      if (inside) return light(row);
      // A right-click can ask for the next menu, so the page hears it.
      const asks = event.button === 2 || (event.button === 0 && event.ctrlKey);
      if (!asks) {
        event.stopImmediatePropagation();
        stopPress();
      }
      shut();
    }, on);
    window.addEventListener('pointerup', (event) => {
      const { row } = under(event);
      if (row && row !== pressed) row.click();
    }, on);
    // It selects no words and leaves the keyboard where it is.
    window.addEventListener('mousedown', (event) => event.preventDefault(), on);
    window.addEventListener('contextmenu', (event) => {
      if (!menu.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
    }, on);

    let word = { letters: '', time: -WORD };
    window.addEventListener('keydown', (event) => {
      const { key, timeStamp: time } = event;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const all = rows();
      const here = all.indexOf(document.activeElement as HTMLElement);
      const last = all.length - 1;
      const places: Record<string, number> = {
        ArrowDown: Math.min(here + 1, last), ArrowUp: here < 0 ? last : Math.max(here - 1, 0), Home: 0, PageUp: 0, End: last, PageDown: last,
      };
      const typing = time - word.time < WORD;
      const letter = key.length === 1 && (key !== ' ' || typing);
      if (!letter && !(key in places) && !['Tab', 'ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Escape'].includes(key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (key in places) useKeyboard(all[places[key]] ?? menu);
      else if (letter) {
        word = { letters: (typing ? word.letters : '') + key.toLowerCase(), time };
        // The same letter again goes to the next row that starts with it.
        const same = [...word.letters].every((one) => one === word.letters[0]);
        const from = same ? here + 1 : Math.max(here, 0);
        const wanted = same ? word.letters[0] : word.letters;
        const found = [...all.slice(from), ...all.slice(0, from)].find((row) => row.textContent!.trim().toLowerCase().startsWith(wanted));
        if (found) useKeyboard(found);
      } else if (key === 'Escape') shut();
      else if ((key === 'Enter' || key === ' ') && !event.repeat) all[here]?.click();
    }, on);

    window.addEventListener('wheel', (event) => {
      if (!menu.contains(event.target as Node) || menu.scrollHeight <= menu.clientHeight) event.preventDefault();
    }, { ...on, passive: false });
    window.addEventListener('resize', () => place(menu, at), on);

    place(menu, at);
    menu.style.overscrollBehavior = 'contain';
    useKeyboard((byKeyboard && rows()[0]) || menu);
    return () => leave.current?.()();
  }, [at.x, at.y, byKeyboard]);

  const run = (onRun: () => void) => {
    const giveBack = leave.current?.();
    if (!giveBack) return;
    onRun();
    onClose();
    // The second click of a double-click, or a second Enter, would land on what is there now.
    moveKeyboard({ focus: giveBack });
  };
  return {
    parts: {
      root: { ref: root, tabIndex: -1 },
      row: (at, place) => ({ behavior: { onRun: () => run(group[at].row[place].behavior.onRun) } }),
    },
  };
}
