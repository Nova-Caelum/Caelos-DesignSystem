// The sentences in the `behavior` of the Permission card, one test for each, named after its key. Real mouse and
// keyboard, in Chromium and in Safari's engine, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DRAFT, steps as stepsOf, takenAway } from '../helpers/alert-app.mjs';

const START = 'clarifying question: ';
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
  ['the draft comes back exactly', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.press('Deny');
    await same({ heard: ['deny'], keyboard: 'box' });
  }],
  ['words written after the draft came back stay', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.keyboard.press('Enter');
    await page.fill('#box', 'new words');
    await page.press('Deny');
    await same({ heard: [{ question: 'why' }, 'deny'], box: 'new words', keyboard: 'box' });
  }],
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
  ['the draft goes away, and the words after the start go to the agent', async (page, same) => {
    const look = await page.look('Clarify');
    assert.equal(await page.pressed('Clarify'), 'false');
    await page.press('Clarify');
    await same({ box: START, keyboard: 'box' });
    assert.equal(await page.pressed('Clarify'), 'true');
    assert.deepEqual(await page.look('Clarify'), look, 'its look does not change');
    await page.keyboard.type('why this file?');
    await page.keyboard.press('Enter');
    assert.equal(await shows(page), true, 'the request stays open');
    assert.equal(await page.pressed('Clarify'), 'false');
    await same({ heard: [{ question: 'why this file?' }], keyboard: 'box' });
  }],
  ['a second press does nothing new', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.press('Clarify');
    await page.keyboard.type(' now');
    await same({ box: `${START}why now`, keyboard: 'box' });
    await page.keyboard.press('Enter');
    await same({ heard: [{ question: 'why now' }], keyboard: 'box' });
  }],
  ['a double-click', async (page, same) => {
    await page.button('Clarify').dblclick();
    await same({ box: START, keyboard: 'box' });
  }],
  ['an empty one is not sent', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('  ');
    await page.click('#send');
    await same({ box: `${START}  `, keyboard: 'box' });
    assert.equal(await page.pressed('Clarify'), 'true');
  }],
  ['the send button of the app does the same as Enter', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.click('#send');
    await same({ heard: [{ question: 'why' }], keyboard: 'box' });
  }],
  ['a second Enter does not send the draft that came back', async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await same({ heard: [{ question: 'why' }], keyboard: 'box' });
  }],
  ['a person who does not clarify sends as always', async (page, same) => {
    await page.click('#box');
    await page.keyboard.press('Enter');
    await same({ sent: [DRAFT], box: '', keyboard: 'box' });
  }],
  ...takenAway('Clarify', START, { press: (page) => page.press('Deny'), heard: ['deny'] }),
]));

test('allow', () => steps([
  ['one press', async (page, same) => {
    await page.press('Allow');
    assert.equal(await shows(page), false);
    await same({ heard: ['allow'], keyboard: 'box' });
  }],
  ['the card closes on its own, and the draft comes back exactly', async (page, same) => {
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
  [`${keys} while Clarify is on goes to the message box`, async (page, same) => {
    await page.press('Clarify');
    await page.keyboard.type('why');
    await page.keyboard.press(keys);
    assert.equal(await shows(page), true);
    await same({ heard: [{ question: 'why' }], keyboard: 'box' });
  }],
  [`${keys} while Clarify is on does not allow, also from Allow`, async (page, same) => {
    await page.press('Clarify');
    await page.pause();
    await page.reach('Allow');
    await page.keyboard.press(keys);
    assert.equal(await shows(page), true);
    await same({ box: START, keyboard: 'Allow' });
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
