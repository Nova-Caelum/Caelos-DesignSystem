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
    window.showCard = () => flushSync(() => setOpen(true));
    window.takeCard = () => flushSync(() => setOpen(false));
    const heard = (what) => { record.heard.push(what); if (!slow) setOpen(false); };
    const messageBox = { focus: () => box.current.focus() };
    const send = () => {
      record.sent.push(box.current.value);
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
    /** What the app heard, the messages it sent, the words in the box and in the open field, and where the keyboard is. */
    told: () => page.evaluate(() => {
      const at = document.activeElement;
      const field = [...document.querySelectorAll('input')].find((one) => one.checkVisibility());
      const name = at === field ? 'field' : at.id || at.getAttribute('aria-label') || at.textContent;
      const { heard, sent, behind } = window.record;
      return {
        heard, sent, behind, box: document.querySelector('#box').value, field: field?.value ?? 'closed',
        keyboard: at === document.body ? 'nowhere' : name,
      };
    }),
    look: (name) => page.button(name).evaluate((element) => {
      const { color, backgroundColor, backgroundImage, boxShadow, backdropFilter } = getComputedStyle(element);
      return { color, backgroundColor, backgroundImage, boxShadow, backdropFilter, drawings: element.querySelectorAll('svg').length };
    }),
    pressed: (name) => page.button(name).getAttribute('aria-pressed'),
    /** What a screen reader hears about a button that opens a field: the state, and which element it opens. */
    async opened(name) {
      const { state, opens } = await page.button(name).evaluate((element) => ({
        state: element.getAttribute('aria-expanded'), opens: document.getElementById(element.getAttribute('aria-controls'))?.tagName,
      }));
      assert.equal(opens, 'INPUT', name);
      assert.equal(await page.pressed(name), null, `${name} opens something, and it is not a switch`);
      return state === 'true';
    },
    /** Where a part of the card is, by the end of its class. */
    place: (part) => page.locator(`[class*=alert-][class$=__${part}]`).filter({ visible: true }).last().boundingBox(),
  });
}

// What `told` gives when nothing happened yet.
const QUIET = { heard: [], sent: [], behind: 0, box: DRAFT, field: 'closed', keyboard: 'nowhere' };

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
 * What the two Alerts say the same about their field: `write` is the button that opens it, `name` is what a screen
 * reader hears, and `sends` is what the app hears and what a person sees when the words "my own" are sent.
 */
export const fieldSteps = (write, name, sends) => [
  ['the field opens, the keyboard goes there, and the button looks the same', async (page, same) => {
    const look = await page.look(write);
    assert.equal(await page.opened(write), false);
    assert.equal(await page.getByRole('textbox', { name, exact: true }).count(), 0);
    await page.press(write);
    await same({ field: '', keyboard: 'field' });
    assert.equal(await page.opened(write), true);
    assert.deepEqual(await page.look(write), look);
    assert.equal(look.drawings, 0, 'no check mark');
    const field = page.getByRole('textbox', { name, exact: true });
    assert.equal(await field.getAttribute('placeholder'), name);
    assert.equal(await page.getByText(name, { exact: true }).filter({ visible: true }).count(), 0, 'only a screen reader hears the label');
  }],
  ['Enter sends the words', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('  my own ');
    await page.keyboard.press('Enter');
    await same(sends);
    assert.equal(await page.opened(write), false);
  }],
  ['the same in StrictMode', async (page, same) => {
    await same();
    await page.press(write);
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await same(sends);
  }, 'strict'],
  ['a double Enter does nothing more', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await same(sends);
  }],
  ['an Enter that stays down does nothing more', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my own');
    await page.keyboard.down('Enter');
    await page.pause();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await same(sends);
  }],
  ['an empty one is not sent', async (page, same) => {
    await page.press(write);
    await page.keyboard.press('Enter');
    await same({ field: '', keyboard: 'field' });
    await page.keyboard.type('  ');
    await page.keyboard.press('Enter');
    await same({ field: '  ', keyboard: 'field' });
  }],
  ['the Enter that ends a word of an input method sends nothing', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my own');
    // A browser says so in two ways: `isComposing`, and in Safari the key code 229.
    for (const more of [{ isComposing: true }, { keyCode: 229 }]) {
      await page.locator('input:focus').dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more });
    }
    await same({ field: 'my own', keyboard: 'field' });
  }],
  ['a second press only moves the keyboard back', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my');
    await page.click('#box');
    await same({ field: 'my', keyboard: 'box' });
    await page.press(write);
    await same({ field: 'my', keyboard: 'field' });
    assert.equal(await page.opened(write), true);
    await page.keyboard.type(' own');
    await page.keyboard.press('Enter');
    await same(sends);
  }],
  ['a double-click opens it once', async (page, same) => {
    await page.button(write).dblclick();
    await same({ field: '', keyboard: 'field' });
  }],
  ...['Enter', 'Space'].map((key) => [`${key} on the button, pressed twice, writes and sends nothing`, async (page, same) => {
    await page.reach(write);
    await page.keyboard.press(key);
    await page.keyboard.press(key);
    await same({ field: '', keyboard: 'field' });
    await page.keyboard.type('my own');
    await page.pause();
    await page.keyboard.press('Enter');
    await same(sends);
  }]),
  ['the message box sends as always, also while the field is open', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my');
    await page.click('#box');
    await page.keyboard.press('Enter');
    await same({ sent: [DRAFT], box: '', field: 'my', keyboard: 'box' });
  }],
  ['the app takes the card away, and the draft was never touched', async (page, same) => {
    await page.press(write);
    await page.keyboard.type('my');
    await page.evaluate(() => window.takeCard());
    await same();
  }, 'strict'],
];
