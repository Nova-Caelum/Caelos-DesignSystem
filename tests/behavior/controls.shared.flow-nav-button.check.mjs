// Exercise the control through the bar, including the app's committed selection and focus.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flowNavApp } from '../helpers/flow-nav-app.mjs';

const inBar = flowNavApp();
const PILL = '.caelos-mobile-flow-nav-button__indicator';
const LINE = '.caelos-mobile-flow-nav-button__selected';
const support = 'rgb(155, 149, 139)';

const paint = (of) => of.evaluate((element) => {
  const { color, backgroundColor, backgroundImage, boxShadow, outlineStyle, transform, opacity } = getComputedStyle(element);
  return { color, backgroundColor, backgroundImage, boxShadow, outlineStyle, transform, opacity };
});

test('keyboard', async () => inBar(async ({ page, button, record, tab }) => {
  const focused = () => page.locator(':focus').getAttribute('aria-label');
  await page.keyboard.press(tab);
  assert.equal(await focused(), 'Chat');
  await page.keyboard.press(tab);
  assert.equal(await focused(), 'Task graph');
  for (const arrow of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) await page.keyboard.press(arrow);
  assert.equal(await focused(), 'Task graph');
  await page.keyboard.down('Enter');
  assert.deepEqual(await record(), ['taskGraph']);
  await page.keyboard.up('Enter');
  await page.keyboard.down('Space');
  assert.deepEqual(await record(), ['taskGraph']);
  await page.keyboard.up('Space');
  assert.deepEqual(await record(), ['taskGraph', 'taskGraph']);
  await page.keyboard.press(tab);
  assert.equal(await focused(), 'Files');
  await page.keyboard.press(tab);
  assert.equal(await focused(), 'Apps');
  await page.keyboard.press(tab);
  assert.equal(await focused(), 'Composer');
  await page.keyboard.press(`Shift+${tab}`);
  assert.equal(await focused(), 'Apps');
  assert.equal(await button('Chat').getAttribute('aria-current'), 'page');
}));

test('disabled', async () => inBar(async ({ page, button, record, tab }) => {
  const files = button('Files, coming soon');
  assert.equal(await files.isDisabled(), true);
  assert.equal(await files.getAttribute('aria-current'), null);
  await files.evaluate((element) => element.click());
  const { x, y, width, height } = await files.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  assert.deepEqual(await record(), []);
  await button('Task graph').focus();
  await page.keyboard.press(tab);
  assert.equal(await page.locator(':focus').getAttribute('aria-label'), 'Apps');
}, { disabled: ['files'] }));

test('hover', async () => inBar(async ({ button }) => {
  const task = button('Task graph');
  const before = await paint(task);
  const pill = await paint(task.locator(PILL));
  await task.hover();
  assert.deepEqual(await paint(task), before);
  assert.deepEqual(await paint(task.locator(PILL)), pill);
}));

test('focus', async () => inBar(async ({ page, button, tab }) => {
  const chat = button('Chat');
  const rest = await paint(chat);
  const pill = await paint(chat.locator(PILL));
  await page.keyboard.press(tab);
  const showing = await paint(chat);
  assert.match(showing.boxShadow, /9px/);
  assert.equal(showing.outlineStyle, 'none');
  assert.equal(showing.color, rest.color);
  assert.deepEqual(await paint(chat.locator(PILL)), pill);
}));

test('pressed', async () => inBar(async ({ page, button, record }) => {
  const task = button('Task graph');
  const before = await paint(task);
  const pill = await paint(task.locator(PILL));
  const { x, y, width, height } = await task.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  assert.deepEqual(await paint(task), before);
  assert.deepEqual(await paint(task.locator(PILL)), pill);
  assert.deepEqual(await record(), []);
  await page.mouse.up();
  assert.deepEqual(await record(), ['taskGraph']);
}));

test('variant', async () => {
  for (const variant of ['tonal', 'overline']) await inBar(async ({ page, button, update }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const chat = button('Chat');
    const task = button('Task graph');
    assert.equal((await paint(chat)).color, variant === 'tonal' ? 'rgb(237, 227, 207)' : support);
    assert.equal((await paint(task)).color, variant === 'tonal' ? support : 'rgb(113, 113, 132)');
    assert.equal((await paint(chat.locator(PILL))).backgroundColor, variant === 'tonal' ? 'rgb(30, 30, 48)' : 'rgba(0, 0, 0, 0)');
    assert.equal(await chat.locator(LINE).count(), variant === 'tonal' ? 0 : 1);
    if (variant === 'overline') {
      assert.equal((await paint(chat.locator(LINE))).opacity, '1');
      assert.equal((await paint(task.locator(LINE))).opacity, '0');
    }
    await update({ current: 'taskGraph' });
    assert.equal(await chat.getAttribute('aria-current'), null);
    assert.equal(await task.getAttribute('aria-current'), 'page');
  }, { variant });
});

test('size', async () => {
  for (const [size, height] of [['compact', 44], ['default', 48], ['comfortable', 54]]) await inBar(async ({ button }) => {
    const chat = button('Chat');
    const [target, pill, glyph] = await Promise.all([chat.boundingBox(), chat.locator(PILL).boundingBox(), chat.locator('svg').boundingBox()]);
    assert.deepEqual([target.width, target.height, pill.width, pill.height, glyph.width, glyph.height], [68, height, 66, 42, 22, 22]);
  }, { size });
});

test('tone', async () => inBar(async ({ page, button, update }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const line = button('Chat').locator(LINE);
  const resting = await paint(line);
  assert.equal(resting.backgroundColor, support);
  await update({ textFieldFocused: true });
  const focused = await paint(line);
  assert.notEqual(focused.backgroundColor, resting.backgroundColor);
  assert.match(focused.backgroundImage, /^linear-gradient/);
  await update({ textFieldFocused: false });
  assert.deepEqual(await paint(line), resting);
}, { variant: 'overline' }));

test('selected', async () => inBar(async ({ page, button, update }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const line = button('Chat').locator(LINE);
  await update({ textFieldFocused: true });
  const cloud = await line.evaluate((element) => element.getAnimations()[0]?.effect.getTiming());
  assert.equal(cloud?.duration, 320);
  assert.match(cloud.easing, /cubic-bezier\(0\.4,\s*0,\s*0\.2,\s*1\)/);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await update({ textFieldFocused: false });
  assert.equal(await line.evaluate((element) => element.getAnimations().length), 0);
}, { variant: 'overline' }));

test('the colour of the line starts from the old look and arrives at the new one', async () => inBar(async ({ page, button }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const changes = await button('Chat').locator(LINE).evaluate((line) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    // What a person sees: the colour of the line, with the flat wash of its picture over it.
    const seen = () => {
      const { backgroundColor, backgroundImage } = getComputedStyle(line);
      const wash = backgroundImage.match(/(?:rgba?|color)\([^)]*\)/)?.[0];
      for (const fill of ['black', backgroundColor, ...(wash ? [wash] : [])]) {
        context.fillStyle = fill;
        context.fillRect(0, 0, 1, 1);
      }
      return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    return [true, false].map((textFieldFocused) => {
      const before = seen();
      window.update({ textFieldFocused });
      const [animation] = line.getAnimations();
      animation.pause();
      const [start, middle, end] = [0, 160, 319.99].map((time) => {
        animation.currentTime = time;
        return seen();
      });
      animation.finish();
      return { before, start, middle, end, after: seen() };
    });
  });
  const near = (one, other) => one.every((value, index) => Math.abs(value - other[index]) <= 1);
  for (const { before, start, middle, end, after } of changes) {
    const message = JSON.stringify({ before, start, middle, end, after });
    assert.ok(!near(before, after), message);
    assert.ok(near(start, before) && near(end, after), message);
    assert.ok(!near(middle, before) && !near(middle, after), message);
  }
}, { variant: 'overline' }));

async function allowSelectionTransitions(page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // draw() suppresses CSS motion for its usual paint assertions. A browser gives its selector back as "*, ::before".
  const removed = await page.evaluate(() => {
    const sheet = document.querySelector('style').sheet;
    const index = [...sheet.cssRules].findIndex((rule) => (
      /^\*, \*?::before$/.test(rule.selectorText) && rule.style.getPropertyPriority('transition') === 'important'
    ));
    if (index === -1) return false;
    sheet.deleteRule(index);
    return true;
  });
  assert.equal(removed, true);
}

test('indicator', async () => {
  for (const variant of ['tonal', 'overline']) await inBar(async ({ page }) => {
    await allowSelectionTransitions(page);
    const part = variant === 'tonal' ? PILL : LINE;
    const paints = await page.locator(part).evaluateAll((parts, variant) => {
      const read = (element) => {
        const style = getComputedStyle(element);
        return variant === 'tonal'
          ? style.backgroundColor
          : [Number(style.opacity), new DOMMatrixReadOnly(style.transform).a];
      };
      const before = parts.map(read);
      window.update({ current: 'taskGraph' });
      const motions = parts.map((element) => {
        const easing = getComputedStyle(element).transitionTimingFunction;
        const animations = element.getAnimations();
        return {
          easing,
          properties: animations.map((animation) => [
            animation.transitionProperty, animation.effect.getTiming().duration,
          ]).sort(),
          animations,
        };
      });
      const mid = parts.map((element, index) => {
        for (const animation of motions[index].animations) {
          animation.pause();
          animation.currentTime = 45;
        }
        return read(element);
      });
      for (const { animations } of motions) for (const animation of animations) animation.finish();
      return {
        before, mid, after: parts.map(read),
        motions: motions.map(({ easing, properties }) => ({ easing, properties })),
      };
    }, variant);

    const properties = (variant === 'tonal' ? ['background-color'] : ['opacity', 'transform']).map((name) => [name, 180]);
    for (const motion of paints.motions.slice(0, 2)) {
      assert.deepEqual(motion.properties, properties);
      assert.match(motion.easing, /cubic-bezier\(0\.16,\s*1,\s*0\.3,\s*1\)/);
    }
    assert.deepEqual(paints.motions.slice(2).map((motion) => motion.properties), [[], []]);
    const endpoints = variant === 'tonal'
      ? ['rgb(30, 30, 48)', 'rgba(0, 0, 0, 0)']
      : [[1, 1], [0, 0.4]];
    assert.deepEqual(paints.before.slice(0, 2), endpoints);
    assert.deepEqual(paints.after.slice(0, 2), [...endpoints].reverse());
    for (const [index, mid] of paints.mid.slice(0, 2).entries()) {
      assert.notDeepEqual(mid, paints.before[index]);
      assert.notDeepEqual(mid, paints.after[index]);
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction((selector) => getComputedStyle(document.querySelector(selector)).transitionProperty === 'none', part);
    const reduced = await page.locator(part).evaluateAll((parts) => {
      window.update({ current: 'chat' });
      return parts.map((element) => {
        getComputedStyle(element).opacity;
        return element.getAnimations().length;
      });
    });
    assert.deepEqual(reduced, [0, 0, 0, 0]);
  }, { variant });
});

test('selection motion continues from its interrupted paint', async () => {
  for (const variant of ['tonal', 'overline']) await inBar(async ({ page }) => {
    await allowSelectionTransitions(page);
    const part = variant === 'tonal' ? PILL : LINE;
    const reversal = await page.locator(part).evaluateAll((parts, variant) => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const read = (element) => {
        const style = getComputedStyle(element);
        if (variant === 'overline') return [Number(style.opacity), new DOMMatrixReadOnly(style.transform).a];
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].map((value) => value / 255);
      };
      const moving = parts.slice(0, 2);
      const start = moving.map(read);
      window.update({ current: 'taskGraph' });
      for (const element of moving) {
        read(element);
        for (const animation of element.getAnimations()) {
          animation.pause();
          animation.currentTime = 27;
        }
      }
      const before = moving.map(read);

      // Reverse the committed selection while both indicators are in flight.
      window.update({ current: 'chat' });
      const counts = moving.map((element) => {
        read(element);
        const animations = element.getAnimations();
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = 0;
        }
        return animations.length;
      });
      const after = moving.map(read);
      for (const element of moving) for (const animation of element.getAnimations()) animation.finish();
      return { start, before, after, end: moving.map(read), counts };
    }, variant);

    const count = variant === 'tonal' ? 1 : 2;
    assert.deepEqual(reversal.counts, [count, count]);
    assert.deepEqual(reversal.end, reversal.start);
    for (const [index, values] of reversal.before.entries()) {
      assert.notDeepEqual(values, reversal.start[index]);
      for (const [channel, value] of values.entries()) {
        assert.ok(Math.abs(reversal.after[index][channel] - value) <= 0.01,
          `${variant}, button ${index}, channel ${channel}: ${reversal.after[index][channel]} vs ${value}`);
      }
    }
  }, { variant });
});
