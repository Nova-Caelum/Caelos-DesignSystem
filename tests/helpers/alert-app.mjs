// A small app around one Alert, for the checks of its sentences: a real message box, a page behind the card, and a
// record of what the app hears. Real presses and real keys only.
import assert from 'node:assert/strict';

import { bothBrowsers, draw } from './drawn-cards.mjs';
import { writeAll } from './written-cards.mjs';

export const DRAFT = ' half a draft,\nwith a second line  ';
const { files } = writeAll('desktop');

// `slow` is an app that does not take the card away after the answer. `later` is an app that shows it after a while.
// `strict` is an app in React's StrictMode: each card comes, goes and comes again before a person sees it.
const APP = `
  import { Fragment, StrictMode } from 'react';
  const record = { heard: [], sent: [], behind: 0 };
  Object.assign(window, { record });
  function App({ children: card, slow = false, later = false, strict = false }) {
    const [open, setOpen] = useState(!later);
    const box = useRef(null);
    const listeners = useRef(new Set());
    window.showCard = () => flushSync(() => setOpen(true));
    window.takeCard = () => flushSync(() => setOpen(false));
    const heard = (what) => { record.heard.push(what); if (!slow) setOpen(false); };
    const [messageBox] = useState({
      read: () => box.current.value,
      write: (words) => { box.current.value = words; },
      focus: () => box.current.focus(),
      onSend: (listener) => { listeners.current.add(listener); return () => { listeners.current.delete(listener); }; },
    });
    const send = () => {
      const words = box.current.value;
      if ([...listeners.current].some((listener) => listener(words))) return;
      record.sent.push(words);
      box.current.value = '';
    };
    const behavior = {
      onAnswer: heard, onAnswers: heard, onClarify: (question) => { record.heard.push({ question }); }, messageBox,
    };
    const Mode = strict ? StrictMode : Fragment;
    return <Mode>
      <button id="behind" style={{ position: 'fixed', inset: 0, width: '100%' }} onClick={() => { record.behind += 1; }}>page</button>
      <textarea id="box" ref={box} defaultValue={${JSON.stringify(DRAFT)}} style={{ position: 'absolute', top: 500, width: 600 }}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); send(); } }} />
      <button id="send" style={{ position: 'absolute', top: 600 }} onClick={send}>send</button>
      <div style={{ position: 'absolute', width: 600 }}>{open ? card(behavior) : null}</div>
    </Mode>;
  }
`;

const browsers = bothBrowsers();

// A page with `card`, JSX that takes the app's `behavior`. `how` is `slow`, `later`, `strict`, more than one or none.
async function open(browser, card, how = '') {
  const page = await draw(browser, files, 'desktop', `<App ${how}>{(behavior) => ${card}}</App>`, { app: APP });
  const tab = browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  return Object.assign(page, {
    button: (name) => page.getByRole('button', { name, exact: true }),
    /** A click, and then the mouse goes away. */
    async press(name) { await page.button(name).click(); await page.mouse.move(990, 790); },
    /** Long enough that the next Enter is a new press, and not the second one of a double press. */
    pause: () => page.waitForTimeout(600),
    /** Safari's Tab passes a button by. Option and Tab reach it. */
    async reach(name) {
      const wanted = await page.button(name).elementHandle();
      for (let press = 0; press < 20; press += 1) {
        if (await wanted.evaluate((element) => element === document.activeElement)) return;
        await page.keyboard.press(tab);
      }
      throw new Error(`the keyboard does not reach ${name}`);
    },
    /** What the app heard, the messages it sent, the words in the box, and where the keyboard is. */
    told: () => page.evaluate(() => {
      const at = document.activeElement;
      const name = at.id || at.getAttribute('aria-label') || at.textContent;
      const { heard, sent, behind } = window.record;
      return { heard, sent, behind, box: document.querySelector('#box').value, keyboard: at === document.body ? 'nowhere' : name };
    }),
    look: (name) => page.button(name).evaluate((element) => {
      const { color, backgroundColor, backgroundImage, boxShadow, backdropFilter } = getComputedStyle(element);
      return { color, backgroundColor, backgroundImage, boxShadow, backdropFilter, drawings: element.querySelectorAll('svg').length };
    }),
    pressed: (name) => page.button(name).getAttribute('aria-pressed'),
  });
}

// What `told` gives when nothing happened yet.
const QUIET = { heard: [], sent: [], behind: 0, box: DRAFT, keyboard: 'nowhere' };

/**
 * Every step of a sentence on its own page, in Chromium and in Safari's engine: [its name, what a person does, `how`].
 * With `same`, a step says what is not quiet by then. React has nothing to say in any of them.
 */
export async function steps(card, all) {
  for (const browser of await browsers()) {
    for (const [name, step, how] of all) {
      const page = await open(browser, card, how);
      const said = `${browser.browserType().name()}: ${name}`;
      await step(page, async (expected) => assert.deepEqual(await page.told(), { ...QUIET, ...expected }, said));
      assert.deepEqual(page.messages, [], said);
      await page.close();
    }
  }
}

/**
 * The app takes the card away, whatever the person was doing: a draft that is put away comes back, and other words in
 * the box stay as they are. `write` is the button that starts a reply. `finish` answers the card.
 */
export const takenAway = (write, start, finish) => {
  const take = (page) => page.evaluate(() => window.takeCard());
  const whileWriting = async (page, same) => {
    await same();
    await page.press(write);
    await page.keyboard.type('half a rep');
    await same({ box: `${start}half a rep`, keyboard: 'box' });
    await take(page);
    await same({ keyboard: 'box' });
  };
  const withOtherWords = (before, heard) => async (page, same) => {
    await before(page);
    await page.fill('#box', 'new words');
    await take(page);
    await same({ heard, box: 'new words', keyboard: 'box' });
  };
  return [
    ['the app takes the card away, and the draft comes back exactly', whileWriting],
    ['the same in StrictMode', whileWriting, 'strict'],
    ['the app takes a card away that nobody used, and the words in the box stay', withOtherWords(async () => {}, []), 'strict'],
    ['the app takes the card away late, and the words written since stay', withOtherWords(async (page) => {
      await page.press(write);
      await finish.press(page);
    }, finish.heard), 'slow strict'],
  ];
};
