// The sentences in the `behavior` of the Question card, one test for each, named after its key. Real mouse and
// keyboard, in Chromium and in Safari's engine, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fieldSteps, steps as stepsOf } from '../helpers/alert-app.mjs';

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
// The rows of the question that shows. The last one is Other, or the field in its place: never both, and no row more.
async function writing(page) {
  const rows = await page.locator('[class$=__answers]').filter({ visible: true }).evaluate((list) => [...list.children]
    .filter((row) => row.checkVisibility()).map((row) => row.querySelector('input')?.placeholder ?? row.textContent));
  assert.equal(rows.length, 3, String(rows));
  const [other, field] = ['Other', 'Other answer'].map((name) => rows.indexOf(name));
  assert.deepEqual([other, field].sort(), [-1, 2], String(rows));
  return field === 2;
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
  ['an answer while you write in the field closes it, and the words are not sent', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('some');
    await page.press('One');
    await shows(page, 'Second?');
    await same({ keyboard: 'Three' });
    await page.press(PREVIOUS);
    assert.equal(await writing(page), false);
    await page.press('Other');
    await same({ field: '', keyboard: 'field' });
    await page.press('One');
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
  ...fieldSteps({ write: 'Other', name: 'Other answer', sends: { keyboard: 'Three' }, opened: writing }),
  ['the words are the answer, and the next question shows', async (page, same) => {
    await page.press('Other');
    await shows(page, 'First?');
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await shows(page, 'Second?');
    await page.press('Four');
    await page.press('Six');
    await same({ heard: [['my own', 'Four', 'Six']], keyboard: 'box' });
  }],
  ['a double Enter does not answer the next question', async (page, same) => {
    await page.press('Other');
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await shows(page, 'Second?');
    await page.pause();
    await page.keyboard.press('Enter');
    await shows(page, 'Third?');
    await page.press('Five');
    await same({ heard: [['my own', 'Three', 'Five']], keyboard: 'box' });
  }],
  ['the same row turns into the field, and nothing above it moves', async (page) => {
    const [last, other] = [await page.place('answer'), await page.place('other')];
    await page.press('Other');
    assert.equal(await writing(page), true);
    assert.equal(await page.button('Other').count(), 0, 'nobody hears or reaches Other now');
    const field = await page.place('input');
    assert.deepEqual([field.x, field.y, field.width], [other.x, other.y, other.width]);
    assert.deepEqual(await page.place('answer'), last);
    await page.press(NEXT);
    await page.press(PREVIOUS);
    assert.equal(await writing(page), false);
    assert.deepEqual(await page.place('other'), other, 'Other is back in its row');
  }],
  ['a screen reader hears a plain button', async (page) => {
    const said = await page.button('Other').evaluate((other) => other.getAttributeNames().filter((name) => name.startsWith('aria-')));
    assert.deepEqual(said, []);
  }],
  ['back at the question, Other has no check mark and no other answer is picked', async (page, same) => {
    await page.press('Other');
    // The same words as an answer on the list are still words of your own.
    await page.keyboard.type('One');
    await page.keyboard.press('Enter');
    await page.press(PREVIOUS);
    await shows(page, 'First?');
    for (const name of ['One', 'Two', 'Other']) assert.equal((await page.look(name)).drawings, 0, name);
    for (const name of ['One', 'Two']) assert.equal(await page.pressed(name), 'false', name);
    assert.equal(await writing(page), false);
    await page.press('Other');
    await same({ field: '', keyboard: 'field' });
  }],
  ['an answer picked before counts until the words are sent', async (page, same) => {
    await page.press('One');
    await page.press(PREVIOUS);
    await page.press('Other');
    assert.equal(await page.pressed('One'), 'true');
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await page.press('Three');
    await page.press('Five');
    await same({ heard: [['my own', 'Three', 'Five']], keyboard: 'box' });
  }],
  ['the last answer, with Enter pressed twice', async (page, same) => {
    for (const name of ['One', 'Three', 'Other']) await page.press(name);
    await page.keyboard.type('my own');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await shows(page);
    await same({ heard: [['One', 'Three', 'my own']], keyboard: 'box' });
  }, 'slow'],
]));

// The words in the field, with an arrow away and the arrow back. `atEnd` is where the keyboard goes when that arrow is off.
const kept = (from, away, back, atEnd) => async (page, same) => {
  for (const name of from) await page.press(name);
  await page.press('Other');
  await page.keyboard.type('half an ans');
  await page.press(away);
  await same({ keyboard: away });
  assert.equal(await writing(page), false, 'the words belong to the other question');
  await page.press('Other');
  await same({ field: '', keyboard: 'field' });
  await page.press(back);
  await same({ keyboard: atEnd });
  assert.equal(await writing(page), false);
  await page.press('Other');
  await same({ field: 'half an ans', keyboard: 'field' });
  await page.keyboard.type('wer');
  await same({ field: 'half an answer', keyboard: 'field' });
  await page.keyboard.press('Enter');
  await shows(page, from.length ? 'First?' : 'Second?');
  await same({ keyboard: from.length ? 'One' : 'Three' });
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
  ['the words in the field are kept', kept([NEXT, NEXT], PREVIOUS, NEXT, 'Five')],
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
  ['the words in the field are kept', kept([], NEXT, PREVIOUS, 'One')],
  ['a key that stays down picks no answer', held([], NEXT, 'Third?', 'Five')],
]));
