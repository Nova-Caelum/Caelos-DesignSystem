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
  // Within that distance of the lower edge the menu ends at the mouse.
  const ends = clientHeight - y < edge;
  Object.assign(menu.style, {
    left: toRight ? `${x + beside}px` : 'auto',
    right: toRight ? 'auto' : `${toLeft ? clientWidth - x + beside : edge}px`,
    top: down ? `${y}px` : 'auto',
    bottom: down ? 'auto' : `${ends ? clientHeight - y : edge}px`,
    // The corner that the motion starts from.
    transformOrigin: `${toRight ? 'left' : 'right'} ${ends ? 'bottom' : 'top'}`,
  });
}

/** The menu grows out of its corner, or goes back into it. Nothing for a person who asks for less motion. */
function play(menu: HTMLElement, way: 'open' | 'close') {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const look = getComputedStyle(menu);
  const value = (name: string) => look.getPropertyValue(`--overlays-shared-context-menu-${name}`).trim();
  // The browser writes a time of the catalog in seconds.
  const time = value(`${way}-ms`);
  const ms = parseFloat(time) * (time.endsWith('ms') ? 1 : 1000);
  const away = `translateY(-${value('open-move')}) scale(${value('open-scale')})`;
  return menu.animate(
    way === 'open' ? { opacity: [0, 1], transform: [away, 'none'] } : { opacity: [1, 0], transform: ['none', away] },
    { duration: ms, easing: value(`${way}-curve`), fill: way === 'open' ? 'none' : 'forwards' },
  );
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
  // The menu is done: the page works again, a row runs, and the menu goes out. Once, so that no row runs on the way out.
  const shut = useRef<(how?: { run?: () => void; now?: boolean }) => void>(() => {});
  const close = useEffectEvent(() => onClose());

  useLayoutEffect(() => {
    const menu = root.current!;
    const before = document.activeElement;
    const startPage = stopPage(menu);
    const listening = new AbortController();
    const on = { capture: true, signal: listening.signal };
    // The menu is there, also while it goes out.
    const drawn = new AbortController();
    const back = () => {
      if (menu.contains(document.activeElement) && before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
    const leave = () => {
      listening.abort();
      keepDark(null);
      startPage();
    };
    const gone = () => {
      if (drawn.signal.aborted) return;
      drawn.abort();
      close();
    };
    shut.current = ({ run, now = false } = {}) => {
      if (listening.signal.aborted) return;
      leave();
      run?.();
      // The row can have taken the menu away, or moved it to another place.
      const motion = now || drawn.signal.aborted ? undefined : play(menu, 'close');
      if (motion) {
        motion.onfinish = gone;
        // The page works already. What a person does there can ask for the next menu, so this one is gone first.
        for (const name of ['pointerdown', 'keydown']) window.addEventListener(name, gone, { capture: true, signal: drawn.signal });
      } else gone();
      // The second click of a double-click, or a second Enter, would land on what is there now.
      if (run) moveKeyboard({ focus: back });
      else back();
      if (motion) menu.inert = true;
    };

    const rows = () => [...menu.querySelectorAll<HTMLElement>(ROW)];
    const under = ({ x, y }: BehaviorProps['at']) => {
      const inside = menu.contains(document.elementFromPoint(x, y));
      // By its place: the browser does not find a row that lets the mouse through.
      const row = inside && rows().find((one) => {
        const { left, right, top, bottom } = one.getBoundingClientRect();
        return x >= left && x < right && y >= top && y < bottom;
      });
      return { inside, row: row || null };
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
      // Safari keeps the row lit for about 0.2 seconds after the mouse goes through it, unless the row leaves the page.
      if (dark?.matches(':hover')) dark.parentElement!.insertBefore(dark, dark.nextSibling);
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
      light(under(mouse).row);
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
      shut.current({ now: asks });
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
      } else if (key === 'Escape') shut.current();
      else if ((key === 'Enter' || key === ' ') && !event.repeat) all[here]?.click();
    }, on);

    window.addEventListener('wheel', (event) => {
      if (!menu.contains(event.target as Node) || menu.scrollHeight <= menu.clientHeight) event.preventDefault();
    }, { ...on, passive: false });
    window.addEventListener('resize', () => place(menu, at), on);

    menu.inert = false;
    place(menu, at);
    menu.style.overscrollBehavior = 'contain';
    // Safari does not read the `user-select` of the card.
    menu.style.webkitUserSelect = 'none';
    useKeyboard((byKeyboard && rows()[0]) || menu);
    play(menu, 'open');
    return () => {
      // Not before: a menu that is out would show again until React takes it away.
      for (const motion of menu.getAnimations()) motion.cancel();
      drawn.abort();
      if (!listening.signal.aborted) leave();
      back();
    };
  }, [at.x, at.y, byKeyboard]);

  return {
    parts: {
      root: { ref: root, tabIndex: -1 },
      row: (inGroup, inRow) => ({ behavior: { onRun: () => shut.current({ run: group[inGroup].row[inRow].behavior.onRun }) } }),
    },
  };
}
