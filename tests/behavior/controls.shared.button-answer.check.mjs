// The sentence in the `behavior` of the answer card. An answer has no behavior file: the card that holds the answers
// picks one and lets go of the other. So this drives the answers where they live, in the Question card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { steps } from '../helpers/alert-app.mjs';

const CARD = `<C.AlertQuestion behavior={behavior} question={[
  { title: 'First?', answer: ['One', 'Two'] },
  { title: 'Second?', answer: ['Three', 'Four'] },
]} />`;

test('activate', () => steps(CARD, [
  ['picks this answer and lets go of the one picked before, until the last question has an answer', async (page, same) => {
    // Back at the first question: which answer is picked, for a screen reader and for the eye.
    const picked = async (...expected) => {
      await page.press('Previous question');
      const found = [];
      for (const name of ['One', 'Two']) {
        const { drawings } = await page.look(name);
        assert.equal(await page.pressed(name), String(drawings === 1), name);
        if (drawings) found.push(name);
      }
      assert.deepEqual(found, expected);
    };
    await page.press('One');
    await picked('One');
    await page.press('Two');
    await picked('Two');
    await page.press('Two');
    await picked('Two');
    await page.press('Next question');
    await page.press('Three');
    await same({ heard: [['Two', 'Three']], keyboard: 'box' });
  }],
]));
