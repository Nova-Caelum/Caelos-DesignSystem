// The sentences in the `behavior` of the Permission card, one test for each, named after its key. Real mouse and
// keyboard, in Chromium and in Safari's engine, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DRAFT, fieldSteps, steps as stepsOf } from '../helpers/alert-app.mjs';

const CARD = '<C.AlertPermission title="Run it?" command="ls" behavior={behavior} />';
const shows = (page) => page.getByRole('dialog').isVisible();
const steps = (all) => stepsOf(CARD, all);

test('open', () => steps([
  ['a person who writes goes on writing', async (page, same) => {
    await page.click('#box');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('more');
    await page.evaluate(() => window.showCard());
    assert.equal(await shows(page), true);
    await page.keyboard.type(' words');
    await same({ box: 'more words', keyboard: 'box' });
  }, 'later'],
  ['nothing takes the keyboard', async (page, same) => {
    await page.evaluate(() => window.showCard());
    assert.equal(await shows(page), true);
    await same();
  }, 'later'],
]));

test('deny', () => steps([
  ['one press', async (page, same) => {
    await page.press('Deny');
    assert.equal(await shows(page), false);
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
  ['the card closes on its own', async (page, same) => {
    await page.press('Deny');
    assert.equal(await shows(page), false);
    await same({ heard: ['deny'], keyboard: 'box' });
  }, 'slow'],
  ['words in the field are not sent', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.press('Deny');
    assert.equal(await shows(page), false);
    await same({ heard: ['deny'], keyboard: 'box' });
  }, 'slow'],
  ['the second press of the mouse does nothing to the page behind', async (page, same) => {
    await page.button('Deny').dblclick();
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
  ['the next press is a new one, and the page gets it', async (page) => {
    await page.button('Deny').dblclick();
    await page.mouse.click(900, 700);
    assert.equal((await page.told()).behind, 1);
  }],
  ['a second press of a key does not send the draft', async (page, same) => {
    await page.reach('Deny');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
  ['a key that stays down does not send the draft', async (page, same) => {
    await page.reach('Deny');
    await page.keyboard.down('Enter');
    await page.pause();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
  ['a later key is a new one, and the box gets it', async (page, same) => {
    await page.reach('Deny');
    await page.keyboard.press('Enter');
    await page.pause();
    await page.keyboard.press('Enter');
    await same({ heard: ['deny'], sent: [DRAFT], box: '', keyboard: 'box' });
  }],
  ['the space bar', async (page, same) => {
    await page.reach('Deny');
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
]));

test('clarify', () => steps([
  ...fieldSteps({
    write: 'Clarify', name: 'Clarifying question', sends: { heard: [{ question: 'my own' }], keyboard: 'box' }, opened: (page) => page.opened('Clarify'),
  }),
  ['the button looks the same while the field is open', async (page) => {
    const look = await page.look('Clarify');
    await page.press('Clarify');
    assert.deepEqual(await page.look('Clarify'), look);
    assert.equal(look.drawings, 0, 'no check mark');
  }],
  ['a second press only moves the keyboard back', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('my');
    await page.click('#box');
    await same({ field: 'my', keyboard: 'box' });
    await page.press('Clarify');
    await same({ field: 'my', keyboard: 'field' });
    assert.equal(await page.opened('Clarify'), true);
    await page.keyboard.type(' own');
    await page.keyboard.press('Enter');
    await same({ heard: [{ question: 'my own' }], keyboard: 'box' });
  }],
  ['the field is as wide as the row of buttons, and stands below it by the space above that row', async (page) => {
    const command = await page.place('command');
    const row = await page.place('actions');
    await page.press('Clarify');
    const field = await page.place('input');
    assert.deepEqual([field.x, field.width], [row.x, row.width]);
    assert.equal(field.y - (row.y + row.height), row.y - (command.y + command.height));
    assert.deepEqual(await page.place('actions'), row, 'the buttons stay where they were');
  }],
  ['the request stays open, and a second question can follow', async (page, same) => {
    for (const words of ['why', 'who']) {
      await page.press('Clarify');
      await same({ heard: words === 'who' ? [{ question: 'why' }] : [], field: '', keyboard: 'field' });
      await page.keyboard.type(words);
      await page.keyboard.press('Enter');
      assert.equal(await shows(page), true);
    }
    await same({ heard: [{ question: 'why' }, { question: 'who' }], keyboard: 'box' });
  }],
]));

test('allow', () => steps([
  ['one press', async (page, same) => {
    await page.press('Allow');
    assert.equal(await shows(page), false);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  ['the card closes on its own, and words in the field are not sent', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.press('Allow');
    assert.equal(await shows(page), false);
    await same({ heard: ['allow'], keyboard: 'box' });
  }, 'slow'],
  ['the second press does nothing to the page behind', async (page, same) => {
    await page.button('Allow').dblclick();
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  ['Enter alone never allows, and the space bar does not', async (page, same) => {
    await page.reach('Allow');
    for (const key of ['Enter', 'Shift+Enter', 'Alt+Enter', 'Space']) await page.keyboard.press(key);
    assert.equal(await shows(page), true);
    await same({ keyboard: 'Allow' });
  }],
  ['no Enter in the field allows, and the space bar does not', async (page, same) => {
    await page.press('Clarify');
    await page.pause();
    for (const key of ['Enter', 'Shift+Enter', 'Alt+Enter', 'Meta+Enter', 'Control+Enter', 'Space']) await page.keyboard.press(key);
    assert.equal(await shows(page), true);
    await same({ field: ' ', keyboard: 'field' });
    await page.keyboard.type('why');
    for (const key of ['Shift+Enter', 'Alt+Enter', 'Meta+Enter', 'Control+Enter']) await page.keyboard.press(key);
    await same({ field: ' why', keyboard: 'field' });
    await page.keyboard.press('Enter');
    assert.equal(await shows(page), true);
    await same({ heard: [{ question: 'why' }], keyboard: 'box' });
  }],
]));

test('keyboard', () => steps(['Meta+Enter', 'Control+Enter'].flatMap((keys) => [
  [`${keys} from the page`, async (page, same) => {
    await page.keyboard.press(keys);
    assert.equal(await shows(page), false);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  [`${keys} from the message box does not send the draft`, async (page, same) => {
    await page.click('#box');
    await page.keyboard.press(keys);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  ...['page', 'Deny', 'Clarify', 'Allow'].map((name) => [`${keys} from ${name}`, async (page, same) => {
    await page.reach(name);
    await page.keyboard.press(keys);
    await same({ heard: ['allow'], keyboard: 'box' });
  }]),
  [`${keys} while the field is open does not allow, from the field or from Allow`, async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.keyboard.press(keys);
    await same({ field: 'why', keyboard: 'field' });
    await page.pause();
    await page.reach('Allow');
    await page.keyboard.press(keys);
    assert.equal(await shows(page), true);
    await same({ field: 'why', keyboard: 'Allow' });
  }],
  [`${keys} allows again when the field is closed`, async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.keyboard.press('Enter');
    await page.pause();
    await page.keyboard.press(keys);
    assert.equal(await shows(page), false);
    await same({ heard: [{ question: 'why' }, 'allow'], keyboard: 'box' });
  }],
  [`${keys} twice does not send the draft`, async (page, same) => {
    await page.keyboard.press(keys);
    await page.keyboard.press(keys);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  [`${keys} that stays down does not send the draft`, async (page, same) => {
    const [first, second] = keys.split('+');
    await page.keyboard.down(first);
    await page.keyboard.down(second);
    await page.pause();
    await page.keyboard.down(second);
    await page.keyboard.up(second);
    await page.keyboard.up(first);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  [`${keys} after the card has closed is not for the card`, async (page, same) => {
    await page.press('Deny');
    await page.pause();
    await page.keyboard.press(keys);
    await same({ heard: ['deny'], sent: [DRAFT], box: '', keyboard: 'box' });
  }, 'slow'],
  [`${keys} that was down before the card came does not allow`, async (page) => {
    const [first, second] = keys.split('+');
    await page.keyboard.down(first);
    await page.keyboard.down(second);
    await page.evaluate(() => window.showCard());
    await page.keyboard.down(second);
    await page.keyboard.up(second);
    await page.keyboard.up(first);
    assert.equal(await shows(page), true);
  }, 'later'],
])));
