// The written phone bar with an app that can defer a selection, cover the bar, and show the keyboard.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flowNavApp } from '../helpers/flow-nav-app.mjs';

const inBar = flowNavApp();
const names = ['Chat', 'Task graph', 'Files', 'Apps'];

test('header', async () => inBar(async ({ page }) => {
  assert.equal(await page.getByRole('navigation', { name: 'Flows' }).count(), 1);
}));

test('list', async () => {
  await inBar(async ({ nav }) => {
    const items = nav.getByRole('list').getByRole('listitem');
    assert.equal(await items.count(), 4);
    assert.deepEqual(await items.getByRole('button').evaluateAll(
      (buttons) => buttons.map((button) => button.getAttribute('aria-label')),
    ), names);
  });
  const measurements = [
    [320, 267.8, 37.1, 46.0], [360, 285.0, 48.5, 50.3], [393, 299.1, 57.9, 55.0],
    [430, 315.0, 68.5, 60.3], [600, 387.8, 117.1, 84.6], [1024, 475.3, 175.4, 113.8],
  ];
  for (const variant of ['tonal', 'overline']) await inBar(async ({ page, nav }) => {
    for (const [width, list, edge, gap] of measurements) {
      await page.setViewportSize({ ...page.viewportSize(), width });
      const values = await nav.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const list = element.querySelector('[role=list]').getBoundingClientRect();
        const glyphs = [...element.querySelectorAll('svg')].map((icon) => icon.getBoundingClientRect());
        const width = Math.min(box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), 780);
        const left = box.left + (box.width - width) / 2;
        return [list.width, glyphs[0].left - left,
          ...glyphs.slice(1).map((glyph, index) => glyph.left - glyphs[index].right)];
      });
      for (const [index, expected] of [list, edge, gap, gap, gap].entries()) {
        assert.ok(Math.abs(values[index] - expected) <= 0.1, `${variant} at ${width}px, measurement ${index}: ${values[index]} vs ${expected}`);
      }
    }
  }, { variant });
});

test('spacer', async () => {
  for (const [variant, cushion] of [['tonal', 8], ['overline', 0]]) await inBar(async ({ nav, update }) => {
    const padding = () => nav.evaluate((element) => {
      const nav = element.getBoundingClientRect();
      const list = element.querySelector('[role=list]').getBoundingClientRect();
      return [list.top - nav.top, nav.bottom - list.bottom];
    });
    assert.deepEqual(await padding(), [cushion, cushion + 34]);
    await update({ safeArea: 0 });
    assert.deepEqual(await padding(), [cushion, cushion]);
  }, { variant, safeArea: 34 });
});

test('activate', async () => inBar(async ({ nav, button, update, record }) => {
  const current = () => nav.locator('[aria-current=page]').getAttribute('aria-label');
  assert.equal(await current(), 'Chat');
  await button('Task graph').click();
  assert.deepEqual(await record(), ['taskGraph']);
  assert.equal(await current(), 'Chat');
  await update({ current: 'taskGraph' });
  assert.equal(await current(), 'Task graph');
  await button('Task graph').click();
  assert.deepEqual(await record(), ['taskGraph', 'taskGraph']);
  assert.equal(await current(), 'Task graph');
}));

test('status', async () => inBar(async ({ page, button }) => {
  const status = page.getByRole('status');
  assert.equal(await status.textContent(), '');
  await button('Files').click();
  assert.equal(await status.textContent(), '');
  const commit = (next) => page.evaluate((state) => {
    window.update(state);
    return [
      document.querySelector('[aria-current=page]').getAttribute('aria-label'),
      document.querySelector('[role=status]').textContent,
    ];
  }, next);
  assert.deepEqual(await commit({ current: 'files' }), ['Files', 'Files']);
  assert.equal(await status.evaluate((element) => getComputedStyle(element).overflow), 'hidden');
  const repeat = await status.evaluate((element) => {
    const observer = new MutationObserver(() => {});
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    window.update({ current: 'files' });
    const records = observer.takeRecords();
    observer.disconnect();
    return records.length;
  });
  assert.equal(repeat, 0);
  assert.deepEqual(await commit({ keyboardUp: true, current: 'apps' }), ['Apps', 'Apps']);
  assert.equal(await page.getByRole('navigation').count(), 0);
  assert.deepEqual(await commit({ keyboardUp: false, current: 'chat' }), ['Chat', 'Chat']);
}));

test('disabled', async () => inBar(async ({ page, nav, button, update, tab, record }) => {
  await update({ inert: true });
  assert.equal(await nav.evaluate((element) => element.inert), true);
  assert.ok(await nav.boundingBox());
  const box = await nav.locator('button').first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press(tab);
  assert.equal(await page.locator(':focus').getAttribute('id'), 'after');
  assert.deepEqual(await record(), []);
  await update({ inert: false });
  assert.equal(await button('Chat').count(), 1);
}));

test('keyboard', async () => inBar(async ({ page, nav, button, update }) => {
  await update({ keyboardUp: true });
  assert.equal(await page.getByRole('navigation').count(), 0);
  assert.equal(await nav.boundingBox(), null);
  await update({ keyboardUp: false });
  assert.equal(await button('Chat').getAttribute('aria-current'), 'page');
}));

test('icon', async () => inBar(async ({ nav, update }) => {
  const glyph = () => nav.locator('button').last().locator('svg').innerHTML();
  const cards = await glyph();
  await update({ appsIcon: 'gamepad' });
  const gamepad = await glyph();
  assert.notEqual(gamepad, cards);
  await update({ appsIcon: 'cards' });
  assert.equal(await glyph(), cards);
}));
