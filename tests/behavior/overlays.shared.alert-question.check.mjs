// The sentences in the `behavior` of the Question card, one test for each, named after its key. Real mouse and
// keyboard, in Chromium and in Safari's engine, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DRAFT, steps as stepsOf, takenAway } from '../helpers/alert-app.mjs';

const START = 'other answer: ';
const CARD = `<C.AlertQuestion behavior={behavior} question={[
  { title: 'First?', answer: ['One', 'Two'] },
  { title: 'Second?', answer: ['Three', 'Four'] },
  { title: 'Third?', answer: ['Five', 'Six'] },
]} />`;
const steps = (all) => stepsOf(CARD, all);
// The titles that a person sees. The name of the card for a screen reader is the same one.
async function shows(page, ...titles) {
  const seen = await page.$$eval('[class$=__title]', (all) => all.filter((one) => one.checkVisibility()).map((one) => one.textContent));
  assert.deepEqual(seen, titles);
  for (const title of titles) assert.equal(await page.getByRole('group', { name: title }).count(), 1, title);
}
const NEXT = 'Next question';
const PREVIOUS = 'Previous question';

test('question', () => steps([
  ['one shows, and the first one is first', async (page, same) => {
    await shows(page, 'First?');
    assert.ok(await page.getByText('Question 1 of 3').isVisible());
    for (const [arrow, title] of [[NEXT, 'Second?'], [NEXT, 'Third?'], [PREVIOUS, 'Second?'], [PREVIOUS, 'First?']]) {
      await page.press(arrow);
      await shows(page, title);
    }
    await same({ keyboard: 'One' });
  }],
]));

test('open', () => steps([
  ['a person who writes goes on writing', async (page, same) => {
    await page.click('#box');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('more');
    await page.evaluate(() => window.showCard());
    await shows(page, 'First?');
    await page.keyboard.type(' words');
    await same({ box: 'more words', keyboard: 'box' });
  }, 'later'],
  ['nothing takes the keyboard', async (page, same) => {
    await page.evaluate(() => window.showCard());
    await shows(page, 'First?');
    await same();
  }, 'later'],
]));

test('answer', () => steps([
  ['each one counts at once, and the last one sends them all', async (page, same) => {
    await page.press('One');
    await shows(page, 'Second?');
    await same({ keyboard: 'Three' });
    await page.press('Four');
    await shows(page, 'Third?');
    await same({ keyboard: 'Five' });
    await page.press('Five');
    await shows(page);
    await same({ heard: [['One', 'Four', 'Five']], keyboard: 'box' });
  }],
  ['the first question without an answer shows, not the next one', async (page, same) => {
    await page.press(NEXT);
    await page.press('Three');
    await shows(page, 'First?');
    await same({ keyboard: 'One' });
    await page.press('Two');
    await shows(page, 'Third?');
    await page.press('Six');
    await same({ heard: [['Two', 'Three', 'Six']], keyboard: 'box' });
  }],
  ['the card closes on its own', async (page, same) => {
    for (const name of ['One', 'Three', 'Five']) await page.press(name);
    await shows(page);
    await same({ heard: [['One', 'Three', 'Five']], keyboard: 'box' });
  }, 'slow'],
  ['an answer while you write under Other brings the draft back', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('some');
    await page.press('One');
    await shows(page, 'Second?');
    await same({ keyboard: 'Three' });
    await page.press('Three');
    await page.press('Other');
    await page.keyboard.type('some');
    await page.press('Five');
    await shows(page);
    await same({ heard: [['One', 'Three', 'Five']], keyboard: 'box' });
  }],
  ['with the keyboard only', async (page, same) => {
    await page.reach('Two');
    for (const title of ['Second?', 'Third?']) {
      await page.keyboard.press('Enter');
      await shows(page, title);
      await page.pause();
    }
    await page.keyboard.press('Enter');
    await same({ heard: [['Two', 'Three', 'Five']], keyboard: 'box' });
  }],
  ['a double-click answers one question', async (page, same) => {
    await page.button('One').dblclick();
    await shows(page, 'Second?');
    await same({ keyboard: 'Three' });
  }],
  ['a key pressed twice, or that stays down, answers one question', async (page, same) => {
    await page.reach('One');
    await page.keyboard.press('Enter');
    await page.keyboard.down('Enter');
    await page.pause();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await shows(page, 'Second?');
    await same({ keyboard: 'Three' });
  }],
  ['the second press on the last answer does nothing to the page behind', async (page, same) => {
    for (const name of ['One', 'Three']) await page.press(name);
    await page.button('Five').dblclick();
    await same({ heard: [['One', 'Three', 'Five']], keyboard: 'box' });
  }],
]));

test('other', () => steps([
  ['the words after the start are the answer', async (page, same) => {
    const look = await page.look('Other');
    assert.equal(await page.pressed('Other'), 'false');
    await page.press('Other');
    await same({ box: START, keyboard: 'box' });
    assert.equal(await page.pressed('Other'), 'true');
    assert.deepEqual(await page.look('Other'), look, 'its look does not change, and there is no check mark');
    assert.equal(look.drawings, 0);
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await shows(page, 'Second?');
    await same({ keyboard: 'box' });
    assert.equal(await page.pressed('Other'), 'false');
    await page.press('Four');
    await page.press('Six');
    await same({ heard: [['my own', 'Four', 'Six']], keyboard: 'box' });
  }],
  ['a second press does nothing new', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('my');
    await page.press('Other');
    await page.keyboard.type(' own');
    await same({ box: `${START}my own`, keyboard: 'box' });
  }],
  ['a double-click', async (page, same) => {
    await page.button('Other').dblclick();
    await same({ box: START, keyboard: 'box' });
  }],
  ['an empty one is not sent', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('  ');
    await page.click('#send');
    await shows(page, 'First?');
    await same({ box: `${START}  `, keyboard: 'box' });
  }],
  ['the send button of the app does the same as Enter', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('my own');
    await page.click('#send');
    await shows(page, 'Second?');
    await same({ keyboard: 'box' });
  }],
  ['back at the question, Other has no check mark and no other answer is picked', async (page, same) => {
    await page.press('Other');
    // The same words as an answer on the list are still words of your own.
    await page.keyboard.type('One');
    await page.keyboard.press('Enter');
    await page.press(PREVIOUS);
    await shows(page, 'First?');
    for (const name of ['One', 'Two', 'Other']) {
      assert.equal((await page.look(name)).drawings, 0, name);
      assert.equal(await page.pressed(name), 'false', name);
    }
    await page.press('Other');
    await same({ box: START, keyboard: 'box' });
  }],
  ['the last answer, with Enter pressed twice', async (page, same) => {
    for (const name of ['One', 'Three', 'Other']) await page.press(name);
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await shows(page);
    await same({ heard: [['One', 'Three', 'my own']], keyboard: 'box' });
  }, 'slow'],
  ['a person who does not press Other sends as always', async (page, same) => {
    await page.click('#box');
    await page.keyboard.press('Enter');
    await shows(page, 'First?');
    await same({ sent: [DRAFT], box: '', keyboard: 'box' });
  }],
  ...takenAway('Other', START, {
    async press(page) { for (const name of ['One', 'Three', 'Five']) await page.press(name); }, heard: [['One', 'Three', 'Five']],
  }),
]));

// The words under Other, with an arrow away and the arrow back. `atEnd` is where the keyboard goes when that arrow is off.
const kept = (from, away, back, atEnd) => async (page, same) => {
  for (const name of from) await page.press(name);
  await page.press('Other');
  await page.keyboard.type('half an ans');
  await page.press(away);
  await same({ keyboard: away });
  assert.equal(await page.pressed('Other'), 'false', 'the words belong to the other question');
  await page.press('Other');
  await same({ box: START, keyboard: 'box' });
  await page.press(back);
  await same({ keyboard: atEnd });
  assert.equal(await page.pressed('Other'), 'false');
  await page.press('Other');
  await same({ box: `${START}half an ans`, keyboard: 'box' });
  await page.keyboard.type('wer');
  await page.keyboard.press('Enter');
  await same({ keyboard: 'box' });
};
// A key that stays down on an arrow. At the end the keyboard goes to an answer, and the key must not pick it.
const held = (from, arrow, last, answer) => async (page, same) => {
  for (const name of from) await page.press(name);
  await page.reach(arrow);
  await page.keyboard.down('Enter');
  for (let press = 0; press < 4; press += 1) await page.keyboard.down('Enter');
  await page.pause();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await shows(page, last);
  await same({ keyboard: answer });
};

test('previous', () => steps([
  ['one back, and the keyboard stays on the arrow until it is off', async (page, same) => {
    await page.press(NEXT);
    await page.press(NEXT);
    await page.press(PREVIOUS);
    await shows(page, 'Second?');
    await same({ keyboard: PREVIOUS });
    await page.press(PREVIOUS);
    await shows(page, 'First?');
    assert.ok(await page.button(PREVIOUS).isDisabled());
    await same({ keyboard: 'One' });
  }],
  ['the words under Other are kept', kept([NEXT, NEXT], PREVIOUS, NEXT, 'Five')],
  ['a key that stays down picks no answer', held([NEXT, NEXT], PREVIOUS, 'First?', 'One')],
]));

test('next', () => steps([
  ['one on, and the keyboard stays on the arrow until it is off', async (page, same) => {
    await page.press(NEXT);
    await shows(page, 'Second?');
    await same({ keyboard: NEXT });
    await page.press(NEXT);
    await shows(page, 'Third?');
    assert.ok(await page.button(NEXT).isDisabled());
    await same({ keyboard: 'Five' });
  }],
  ['the words under Other are kept', kept([], NEXT, PREVIOUS, 'One')],
  ['a key that stays down picks no answer', held([], NEXT, 'Third?', 'Five')],
]));
