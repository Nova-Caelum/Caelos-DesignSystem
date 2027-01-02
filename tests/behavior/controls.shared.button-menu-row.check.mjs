// The sentence in the `behavior` of the menu row, on both platforms. Real mouse and keyboard, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bothBrowsers, draw } from '../helpers/drawn-cards.mjs';
import { writeAll } from '../helpers/written-cards.mjs';

const PLATFORMS = ['desktop', 'mobile'];
const written = Object.fromEntries(PLATFORMS.map((platform) => [platform, writeAll(platform).files]));
const browsers = bothBrowsers();
const ASKS = 'Are you sure?';

// A menu with two rows that ask, one that does not, and a button outside it. `window.record` is what the app hears.
const APP = `
  const record = [];
  Object.assign(window, { record });
  function App() {
    const [open, setOpen] = useState(true);
    Object.assign(window, { setOpen: (next) => flushSync(() => setOpen(next)) });
    const row = (label, more) => <C.ButtonMenuRow icon="Archive" label={label} {...more} behavior={{ onRun: () => { record.push(label); } }} />;
    return <>
      {open ? <div role="menu" aria-label="Actions" style={{ width: 300, padding: 20 }}>
        {row('Archive', { confirm: true })}{row('Delete', { confirm: true })}{row('Rename')}
      </div> : null}
      <button id="outside" style={{ position: 'absolute', top: 500 }}>outside</button>
    </>;
  }
`;

const steps = (all) => async (t) => {
  for (const browser of await browsers()) {
    for (const platform of PLATFORMS) {
      for (const [name, step] of all) {
        await t.test(`${browser.browserType().name()}, ${platform}: ${name}`, async () => {
          const page = await draw(browser, written[platform], platform, '<App />', { app: APP });
          const row = (at) => page.getByRole('menuitem').nth(at);
          /** What the rows say, and what the app heard. */
          const same = async (words, heard = []) => {
            assert.deepEqual(await page.getByRole('menuitem').allTextContents(), words);
            assert.deepEqual(await page.evaluate(() => window.record), heard);
          };
          try {
            await step(page, { row, same });
            assert.deepEqual(page.messages, []);
          } finally {
            await page.close();
          }
        });
      }
    }
  }
};

const REST = ['Archive', 'Delete', 'Rename'];
const ASKING = [ASKS, 'Delete', 'Rename'];

test('confirm', steps([
  ['a row that does not ask runs at the first press', async (page, { row, same }) => {
    await row(2).click();
    await same(REST, ['Rename']);
  }],
  ['the first press asks, the second one runs it, and then it has its own words again', async (page, { row, same }) => {
    await same(REST);
    await row(0).click();
    await same(ASKING);
    assert.equal(await row(0).getAttribute('data-confirming'), 'true');
    await row(0).click();
    await same(REST, ['Archive']);
  }],
  ['a double-click is one press: it asks', async (page, { row, same }) => {
    await row(0).dblclick();
    await same(ASKING);
    await row(0).click();
    await same(REST, ['Archive']);
  }],
  ...['Enter', 'Space'].map((key) => [`${key} asks, and ${key} again runs it`, async (page, { row, same }) => {
    await row(0).focus();
    await page.keyboard.press(key);
    await same(ASKING);
    await page.keyboard.press(key);
    await same(REST, ['Archive']);
  }]),
  ['an Enter that stays down is one press', async (page, { row, same }) => {
    await row(0).focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await same(ASKING);
  }],
  ['a press on another row cancels it', async (page, { row, same }) => {
    await row(0).click();
    await row(1).click();
    await same(['Archive', ASKS, 'Rename']);
    await row(2).click();
    await same(REST, ['Rename']);
  }],
  ['the keyboard on another row cancels it', async (page, { row, same }) => {
    await row(0).focus();
    await page.keyboard.press('Enter');
    await same(ASKING);
    await page.keyboard.down('ArrowDown');
    await row(1).focus();
    await page.keyboard.up('ArrowDown');
    await same(REST);
  }],
  ['the mouse that passes over another row does not, also when the row under it gets the keyboard', async (page, { row, same }) => {
    await row(0).click();
    await row(1).hover();
    await same(ASKING);
    await row(1).focus();
    await same(ASKING);
    await row(0).click();
    await same(REST, ['Archive']);
  }],
  ['a press in the menu, beside the rows, does not', async (page, { row, same }) => {
    await row(0).click();
    const menu = await page.getByRole('menu').boundingBox();
    await page.mouse.click(menu.x + 5, menu.y + 5);
    await same(ASKING);
  }],
  ['the menu that closes cancels it', async (page, { row, same }) => {
    await row(0).click();
    await same(ASKING);
    await page.click('#outside');
    await same(REST);
    await row(0).click();
    await same(ASKING);
    await page.evaluate(() => window.setOpen(false));
    await page.evaluate(() => window.setOpen(true));
    await same(REST);
  }],
]));
