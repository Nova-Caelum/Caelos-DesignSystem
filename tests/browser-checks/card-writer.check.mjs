// The written cards in real browsers. The published Button look (frozen from 26cca79) is the baseline.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { classOf } from '../../atelier-engine/lib/card-parts.mjs';
import { droppedValues } from '../../atelier-engine/lib/css-kept.mjs';
import { controlPreset, fieldSurfaceRecipe } from '../../src/tier-3/control-preset.mjs';
import { recipeCss } from '../../viewer/recipe-css.mjs';
import { chrome, computed, draw as drawFiles, safari } from '../helpers/drawn-cards.mjs';
import { FIELD, PANEL, withCards } from '../helpers/new-card.mjs';
import {
  accepting, bundle, exampleJsx, folder, NOTICE_LINE, permissionWithDeny, root, tokens, write, writeAll,
} from '../helpers/written-cards.mjs';

const fixture = (name) => readFileSync(path.join(root, 'tests/fixtures/recipes', `${name}.fixture`), 'utf8');
const publishedCss = fixture('published-button.css');
const published = JSON.parse(fixture('published-button.computed.json'));
const PLATFORMS = ['desktop', 'mobile'];
const written = Object.fromEntries(PLATFORMS.map((platform) => [platform, writeAll(platform)]));
// What the package ships for one platform: the files on disk, with the behavior files that they import.
const shipped = (platform) => Object.fromEntries([folder(platform), '/src/behavior/'].flatMap((from) => (
  readdirSync(path.join(root, from)).map((name) => [from + name, readFileSync(path.join(root, from, name), 'utf8')]))));
const VARIANTS = ['primary', 'tonal', 'text'];
const PAINT = ['color', 'textShadow', 'textDecorationLine', 'backgroundColor', 'backgroundImage', 'backdropFilter', 'boxShadow'];
const STATES = ['hover', 'focus', 'pressed', 'success', 'disabled'];
const draw = (browser, platform, jsx, { files = written[platform].files, ...more } = {}) => drawFiles(browser, files, platform, jsx, more);

let blink;
before(async () => { blink = await chrome(); });
after(async () => { await blink?.close(); });

// ---------------------------------------------------------------- paint and precedence

for (const platform of PLATFORMS) {
  // The phone does not ship a Button yet, so its files are written here.
  const files = platform === 'desktop' ? shipped(platform) : written[platform].files;
  test(`Chromium, ${platform}: 3 looks, 32 mixes of states, 7 properties, all 672 the same as published`, async () => {
    const mixes = VARIANTS.flatMap((variant) => Array.from({ length: 32 }, (_, mask) => ({ variant, mask, id: `${variant}-${mask}` })));
    const page = await draw(blink, platform, mixes.map(({ variant, mask, id }) => (
      `<C.Button id="${id}" label="x" variant="${variant}" success={${Boolean(mask & 8)}} disabled={${Boolean(mask & 16)}} />`)).join(''), { files });
    const session = await page.context().newCDPSession(page);
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root: top } = await session.send('DOM.getDocument');
    let same = 0;
    const wrong = [];
    for (const { variant, mask, id } of mixes) {
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: top.nodeId, selector: `#${id}` });
      const forced = [...(mask & 1 ? ['hover'] : []), ...(mask & 2 ? ['focus', 'focus-visible'] : []), ...(mask & 4 ? ['active'] : [])];
      await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: forced });
      // On a phone, hover counts as not there.
      const on = STATES.filter((name, bit) => mask & (1 << bit) && !(platform === 'mobile' && name === 'hover'));
      const expected = published[`${variant}|${on.join('+') || 'default'}`];
      const actual = await computed(page, `#${id}`, PAINT);
      for (const name of PAINT) {
        if (actual[name] === expected[name]) same += 1;
        else wrong.push(`${id} ${name}: ${actual[name]} is not ${expected[name]}`);
      }
    }
    await page.close();
    assert.deepEqual(wrong, []);
    assert.equal(same, 672);
  });
}

// ---------------------------------------------------------------- Safari's engine

test('WebKit: the six single states of each look, made with a real mouse and keyboard, the same as published', async () => {
  const browser = await safari();
  try {
    for (const platform of PLATFORMS) {
      const names = VARIANTS.flatMap((variant) => ['live', 'success', 'disabled'].map((state) => ({ variant, state })));
      const page = await draw(browser, platform,
        names.map(({ variant, state }) => `<p><C.Button id="new-${variant}-${state}" label="x" variant="${variant}" success={${state === 'success'}} disabled={${state === 'disabled'}} /></p>`).join(''),
        { css: publishedCss, html: names.map(({ variant, state }) => `<p><button id="old-${variant}-${state}" class="published-${variant}" ${state === 'success' ? 'data-state="success"' : ''} ${state === 'disabled' ? 'disabled' : ''}>x</button></p>`).join('') });
      const away = async () => { await page.mouse.move(990, 790); await page.evaluate(() => document.activeElement?.blur()); };
      const make = {
        default: async () => {},
        hover: (selector) => page.hover(selector),
        focus: async (selector) => {
          // Safari's Tab passes a button by. Option and Tab reach it.
          for (let press = 0; press < 40; press += 1) {
            await page.keyboard.press('Alt+Tab');
            if (await page.$eval(selector, (element) => element === document.activeElement)) return;
          }
          assert.fail(`the keyboard does not reach ${selector}`);
        },
        pressed: async (selector) => { await page.hover(selector); await page.mouse.down(); },
      };
      let same = 0;
      for (const variant of VARIANTS) {
        const read = async (side, state) => {
          const selector = `#${side}-${variant}-${make[state] ? 'live' : state}`;
          await away();
          await make[state]?.(selector);
          if (state === 'focus') assert.ok(await page.$eval(selector, (element) => element.matches(':focus-visible')), selector);
          if (state === 'pressed') assert.ok(await page.$eval(selector, (element) => element.matches(':active')), selector);
          const values = await computed(page, selector, PAINT);
          if (state === 'pressed') await page.mouse.up();
          return values;
        };
        const rest = await read('old', 'default');
        for (const state of ['default', 'hover', 'focus', 'pressed', 'success', 'disabled']) {
          const old = await read('old', state);
          // Both sides could miss a state and still agree.
          if (state !== 'default') assert.notDeepEqual(old, rest, `${variant} ${state} shows on the published Button`);
          assert.deepEqual(await read('new', state), platform === 'mobile' && state === 'hover' ? rest : old, `${platform} ${variant} ${state}`);
          same += 1;
        }
      }
      assert.equal(same, 18, platform);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('WebKit: a written Button keeps nothing of the browser\'s own button', async () => {
  const browser = await safari();
  try { await ownLook(browser); } finally { await browser.close(); }
});
test('Chromium: a written Button keeps nothing of the browser\'s own button', () => ownLook(blink));

async function ownLook(browser) {
  const names = ['appearance', 'textAlign', 'textTransform', 'textIndent', 'fontStyle', 'marginTop', 'outlineStyle', 'webkitTextFillColor'];
  const page = await draw(browser, 'desktop', '<div id="plain" style={{ color: "rgb(1, 2, 3)" }}><C.Button id="own" label="x" /></div>');
  const own = await computed(page, '#own', [...names, 'color']);
  const plain = await computed(page, '#plain', names);
  assert.equal(own.webkitTextFillColor, own.color);
  for (const name of names.slice(0, -1)) assert.equal(own[name], plain[name], name);
  await page.close();
}

// ---------------------------------------------------------------- values that CSS does not have

const dropped = (browser, card, result) => droppedValues(browser, [{ card, css: result.files[`${result.name}.css`] }], tokens);

for (const [engine, open] of [['Chromium', chrome], ['WebKit', safari]]) {
  test(`${engine} keeps every declaration of every written style sheet`, async () => {
    const browser = await open();
    try {
      const sheets = PLATFORMS.flatMap((platform) => written[platform].results
        .map(({ card, name, files }) => ({ card, css: files[`${name}.css`] })));
      assert.deepEqual(await droppedValues(browser, sheets, tokens), []);
    } finally { await browser.close(); }
  });
}

test('a value that CSS does not have is refused, with the card, the part, the property and the value', async () => {
  const from = withCards([NOTICE_LINE.text.replace('text-align: center', 'text-align: middle')]);
  assert.deepEqual(from.problems, [], 'the reader knows the names of properties, not their values');
  const card = from.cards.get(NOTICE_LINE.id);
  assert.deepEqual(await dropped(blink, card, write('notice-line', { from, by: accepting() })),
    [{ card: NOTICE_LINE.id, part: 'title', property: 'text-align', value: 'middle' }]);
});

test('a catalog value of the wrong sort is refused too: a colour is not a gap', async () => {
  const from = withCards([NOTICE_LINE.text.replace('gap: "{base.space.px-8}"', 'gap: "{sys.color.danger}"')]);
  const card = from.cards.get(NOTICE_LINE.id);
  assert.deepEqual(await dropped(blink, card, write('notice-line', { from, by: accepting() })),
    [{ card: NOTICE_LINE.id, part: 'root', property: 'gap', value: '{sys.color.danger}' }]);
});

test('a wrong value in a state, in a rule and in a layer names the part', async () => {
  const text = NOTICE_LINE.text
    .replace('props: none', 'props:\n  disabled: { type: boolean, default: false }')
    .replace('  accessibility:', '  rules:\n    - { id: off, when: { disabled: true }, title: { white-space: never } }\n  accessibility:')
    .replace('display: grid,', 'display: grid, "::before": { content: "\'\'", position: middle },');
  const from = withCards([text]);
  const card = from.cards.get(NOTICE_LINE.id);
  assert.deepEqual((await dropped(blink, card, write('notice-line', { from, by: accepting() })))
    .map(({ part, property, value }) => [part, property, value]), [['root ::before', 'position', 'middle'], ['title', 'white-space', 'never']]);
});

// ---------------------------------------------------------------- sizes

// The numbers on the card, worked out by hand from the card and the catalog. This shows that the writer
// follows the card. It does not show that the card is right.
const SIZES = {
  // the props, then: height, padding, corner, gap, text, the icon's width and height
  'large': ['', ['44px', '8px 15px', '12px', '8px', '14px', '20px', '20px']],
  'medium': ['size="md"', ['32px', '8px 16px', '10px', '8px', '14px', '15px', '15px']],
  'medium text': ['size="md" variant="text"', ['32px', '8px', '10px', '8px', '14px', '15px', '15px']],
  'icon only, large': ['isLabelHidden', ['44px', '0px', '12px', '8px', '14px', '20px', '20px'], '44px'],
  'icon only, medium': ['isLabelHidden size="md"', ['32px', '0px', '10px', '8px', '14px', '15px', '15px'], '34px'],
  'pressed, large': ['', ['42px', '8px 15px', '12px', '8px', '14px', '20px', '20px']],
  'pressed, medium': ['size="md"', ['30px', '8px 16px', '10px', '8px', '14px', '15px', '15px']],
};
for (const platform of PLATFORMS) {
  for (const [name, [props, expected, wide]] of Object.entries(SIZES)) {
    test(`sizes, ${platform}: ${name}`, async () => {
      const page = await draw(blink, platform, `<C.Button id="one" label="Allow" icon="Plus" ${props} />`);
      if (name.startsWith('pressed')) { await page.hover('#one'); await page.mouse.down(); }
      const box = await computed(page, '#one', ['height', 'padding', 'borderRadius', 'gap', 'fontSize']);
      const icon = await computed(page, '#one svg', ['width', 'height']);
      // The card does not say the size of its text. The defaults say 14px, and 16px on the phone.
      const text = platform === 'mobile' ? expected.with(4, '16px') : expected;
      assert.deepEqual([...Object.values(box), ...Object.values(icon)], text);
      assert.equal((await computed(page, '#one', ['boxSizing'])).boxSizing, 'border-box', 'the height holds the padding and the edge');
      if (wide) assert.equal((await computed(page, '#one', ['width'])).width, wide);
      const label = await computed(page, '#one .' + `caelos-${platform}-button__label`, ['display']);
      assert.equal(label.display, props.includes('isLabelHidden') ? 'none' : 'block');
      await page.close();
    });
  }
}

test('the line of an icon is 1/12 of its frame, in the files that ship for each platform', async () => {
  for (const platform of PLATFORMS) {
    const page = await draw(blink, platform, '<C.Icon id="a" glyph="Plus" size="compact" /><C.Icon id="b" glyph="Plus" /><C.Icon id="c" glyph="Plus" size="comfortable" />',
      { files: shipped(platform) });
    for (const [id, size] of [['a', 16], ['b', 20], ['c', 24]]) {
      const drawn = await computed(page, `#${id}`, ['width', 'height', 'strokeWidth', 'fill']);
      assert.deepEqual(Object.values(drawn), [`${size}px`, `${size}px`, '8.33333%', 'none'], platform);
    }
    await page.close();
  }
});

test('the letters and words of a Button are spaced for the size of its label, not for the size of the Button', async () => {
  const [ui, primary, words] = ['tracking-ui', 'tracking-ui-primary', 'word-spacing-ui']
    .map((name) => Number(new RegExp(`--base-type-${name}: ([\\d.]+);`).exec(tokens)[1]));
  for (const platform of PLATFORMS) {
    for (const size of ['md', 'lg']) {
      for (const variant of VARIANTS) {
        const page = await draw(blink, platform, `<C.Button label="Allow this one" size="${size}" variant="${variant}" />`);
        const label = Object.values(await computed(page, `.caelos-${platform}-button__label`, ['fontSize', 'letterSpacing', 'wordSpacing'])).map(parseFloat);
        const [text] = label;
        const wanted = [text, text * (size === 'md' && variant === 'primary' ? primary : ui), text * words];
        assert.deepEqual(label.map((number) => number.toFixed(3)), wanted.map((number) => number.toFixed(3)), `${platform} ${size} ${variant}`);
        await page.close();
      }
    }
  }
});

// ---------------------------------------------------------------- a card that is new to the repo

test('a slot that takes free content draws what the screen puts in it, and the text has the default size of the platform', async () => {
  const from = withCards([PANEL]);
  for (const [platform, ...text] of [['desktop', '14px', '20px'], ['mobile', '16px', '24px']]) {
    const { files } = writeAll(platform, { from });
    const page = await draw(blink, platform, '<C.Panel title="Usage" body={<Counter />} /><C.Panel title="Nothing" />', {
      files,
      app: 'const Counter = () => { const [count, add] = useState(0); return <button id="count" onClick={() => add(count + 1)}>{count}</button>; };',
    });
    await page.click('#count');
    const body = `.caelos-${platform}-panel__body`;
    assert.equal(await page.locator(`${body} > #count`).innerText(), '1', 'the element of the screen is alive in the part');
    assert.equal(await page.locator(body).count(), 1, 'no content, no part');
    assert.deepEqual(Object.values(await computed(page, `.caelos-${platform}-panel__title`, ['fontSize', 'lineHeight'])), text, platform);
    assert.deepEqual(page.messages, [], platform);
    await page.close();
  }
});

// ---------------------------------------------------------------- a text field

// The colour of the words as a browser paints it. A field has a layer inside that a script cannot ask.
const inkOf = async (page, selector) => {
  const data = await page.evaluate(async (source) => {
    const image = Object.assign(new Image(), { src: source });
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, image.width, image.height).data];
  }, `data:image/png;base64,${(await page.locator(selector).screenshot()).toString('base64')}`);
  // The page is black, so the brightest pixel is inside a letter.
  let best = [0, 0, 0];
  for (let at = 0; at < data.length; at += 4) if (data[at] + data[at + 1] + data[at + 2] > best[0] + best[1] + best[2]) best = data.slice(at, at + 3);
  return best;
};
const near = (actual, expected, said) => assert.ok(actual.every((channel, at) => Math.abs(channel - expected[at]) <= 6), `${said}: ${actual} is not ${expected}`);

for (const [engine, open] of [['Chromium', chrome], ['WebKit', safari]]) {
  test(`${engine}: a text field shows only what the card says, in each state, with a real mouse and keyboard`, async () => {
    const browser = await open();
    try {
      const { files } = writeAll('desktop', { from: withCards([FIELD]) });
      const page = await draw(browser, 'desktop', `
        <C.OneLine id="own" label="Name" placeholder="████" description="As on your passport" />
        <C.OneLine id="off" label="Off" defaultValue="████" disabled />
        <C.OneLine id="only" label="Only a reader hears it" placeholder="Search" isLabelHidden />
        <C.OneLine id="gone" label="Gone" hidden />`, { files, css: 'body { background: #000; color: #fff; }' });
      assert.deepEqual(page.messages, []);
      const [muted, dim, cream, blue] = await page.evaluate((names) => names.map((name) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = `var(${name})`;
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      }), ['--primitives-shared-typography-tone-muted', '--primitives-shared-typography-tone-dim', '--primitives-shared-typography-tone-default',
        '--primitives-shared-recipes-focus-foreground']);
      const channels = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number);
      const ink = async () => (await computed(page, '#own', ['color'])).color;

      // Nothing of the browser's own field is left: it has the look of the plain element around it.
      const look = ['appearance', 'backgroundColor', 'borderTopWidth', 'outlineStyle', 'paddingLeft', 'display', 'cursor', 'fontFamily', 'fontSize', 'letterSpacing'];
      assert.deepEqual(await computed(page, '#own', look), await computed(page, '.caelos-desktop-one-line', look));
      const box = await page.locator('#own').boundingBox();
      assert.deepEqual([box.width, box.height], [await page.evaluate(() => document.querySelector('.caelos-desktop-one-line').clientWidth), 44]);

      // The placeholder keeps its colour in each state, and the typed words have the colour of the state.
      assert.equal(await ink(), muted);
      near(await inkOf(page, '#own'), channels(dim), 'the placeholder at rest');
      await page.hover('#own');
      assert.equal(await ink(), blue);
      if (engine === 'Chromium') assert.equal((await computed(page, '#own', ['color'], '::placeholder')).color, dim);
      near(await inkOf(page, '#own'), channels(dim), 'the placeholder under the mouse');
      await page.click('#own');
      assert.equal(await ink(), cream, 'the keyboard beats the mouse');
      assert.equal((await computed(page, '#own', ['outlineStyle'])).outlineStyle, 'none');
      await page.keyboard.type('████');
      await page.mouse.move(990, 790);
      near(await inkOf(page, '#own'), channels(cream), 'the typed words');

      // Off: half of the colour of the card, and not a grey of the browser.
      assert.ok(await page.locator('#off').isDisabled());
      const half = channels(muted).map((channel) => channel / 2);
      near(await inkOf(page, '#off'), half, 'a field that is off');
      await page.locator('#off').hover({ force: true });
      near(await inkOf(page, '#off'), half, 'a field that is off, under the mouse');
      assert.equal((await computed(page, '#off', ['cursor'])).cursor, 'not-allowed');

      // The words around it.
      for (const name of ['Name', 'Only a reader hears it']) assert.equal(await page.getByRole('textbox', { name, exact: true }).count(), 1, name);
      assert.equal(await page.getByText('Only a reader hears it').isVisible(), false);
      await page.mouse.click(990, 790);
      assert.notEqual(await page.evaluate(() => document.activeElement.id), 'own');
      await page.getByText('Name', { exact: true }).click();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'own', 'a press on the label goes to the field');
      assert.equal(await page.locator('.caelos-desktop-one-line:has(#gone)').boundingBox(), null, 'all of a hidden field is gone');
      await page.close();
    } finally { await browser.close(); }
  });
}

// The published recipe is paint only. The size, the corners and the type come from the same catalog entry as the card's.
const publishedField = [
  ...Object.entries(controlPreset.globalCss).map(([selector, lines]) => recipeCss(selector, lines)),
  recipeCss('.published-field', fieldSurfaceRecipe.base),
  `.published-field { border-radius: var(--controls-shared-input-radius); }
  .published-field input { all: unset; box-sizing: border-box; display: block; width: 100%; min-height: var(--controls-shared-input-min-height);
    padding: var(--controls-shared-input-block-inset) var(--controls-shared-input-control-inset); }
  .published-field input::placeholder { color: var(--controls-shared-input-supporting-ink); }`,
].join('\n');

const paintOf = (box) => box.evaluate((element, names) => [undefined, '::before'].map((layer) => {
  const style = getComputedStyle(element, layer);
  return Object.fromEntries(names.map((name) => [name, style[name]]));
}), [...PAINT, 'opacity', 'borderRadius', 'position', 'inset', 'zIndex', 'isolation', 'pointerEvents', 'content', 'width', 'height']);

// The box, its wash, the words and a picture of a field in each state, made with a real mouse and keyboard. The first
// field of the page is on, and the second one is off.
async function fieldStates(browser, jsx) {
  const page = await draw(browser, 'desktop', `<main>${jsx}</main>`, {
    css: `${publishedField}\nmain { display: grid; gap: 40px; padding: 40px; width: 400px;
      font: var(--controls-shared-input-text-weight) var(--controls-shared-input-text-size)/var(--controls-shared-input-text-line) var(--controls-shared-input-family);
      letter-spacing: calc(var(--base-type-tracking-ui) * 1em); word-spacing: calc(var(--base-type-word-spacing-ui) * 1em); }`,
  });
  assert.deepEqual(page.messages, []);
  const [on, off] = [0, 1].map((at) => page.locator('input').nth(at));
  const found = {};
  for (const [state, field, make] of [
    ['rest', on, () => {}],
    ['hover', on, () => on.hover()],
    ['focus', on, () => on.focus()],
    ['focus under the mouse, with words', on, async () => { await on.click(); await page.keyboard.type('Research'); }],
    ['off', off, () => {}],
    ['off under the mouse', off, () => off.hover({ force: true })],
  ]) {
    await page.mouse.move(990, 790);
    await page.evaluate(() => document.activeElement?.blur());
    await make();
    const box = field.locator('..');
    found[state] = {
      styles: [
        ...await paintOf(box),
        await field.evaluate((element) => { const { color, opacity, padding } = getComputedStyle(element); return { color, opacity, padding }; }),
      ],
      // The whole page, so that the glow around the field is in the picture too.
      picture: `data:image/png;base64,${(await page.screenshot({ caret: 'hide' })).toString('base64')}`,
    };
  }
  await page.close();
  return found;
}

// How many pixels of two pictures differ by more than one step of 255, and the largest step. Chromium on Linux gives one
// step between two pictures of the same paint now and then (one run of three, with a typed word in the field). The
// smallest real change here is hover on an empty field: two steps.
const apart = (page, pictures) => page.evaluate(async (sources) => {
  const [one, two] = await Promise.all(sources.map(async (source) => {
    const image = Object.assign(new Image(), { src: source });
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  if (one.length !== two.length) return { pixels: Infinity, step: Infinity };
  let [pixels, step] = [0, 0];
  for (let at = 0; at < one.length; at += 4) {
    const far = Math.max(...[0, 1, 2].map((channel) => Math.abs(one[at + channel] - two[at + channel])));
    if (far > 1) pixels += 1;
    step = Math.max(step, far);
  }
  return { pixels, step };
}, pictures);

for (const [engine, open] of [['Chromium', chrome], ['WebKit', safari]]) {
  test(`${engine}: the text field has the paint of the published one in each state, by its styles and by its picture`, async () => {
    const browser = await open();
    try {
      const more = 'placeholder="Name your workspace"';
      const now = await fieldStates(browser, `<C.Input label="Name" isLabelHidden ${more} /><C.Input label="Off" isLabelHidden disabled ${more} />`);
      const before = await fieldStates(browser, `<div className="published-field"><input ${more} /></div><div className="published-field"><input disabled ${more} /></div>`);
      const blank = await browser.newPage();
      for (const state of Object.keys(before)) {
        assert.deepEqual(now[state].styles, before[state].styles, state);
        const { pixels, step } = await apart(blank, [now[state].picture, before[state].picture]);
        assert.equal(pixels, 0, `${state}: ${pixels} pixels of the picture are not the published ones, by up to ${step} of 255`);
      }
      // Both sides could miss a state and still agree, and the picture check could see nothing.
      for (const state of ['hover', 'focus', 'off']) assert.ok((await apart(blank, [now.rest.picture, now[state].picture])).pixels > 100, `${state} looks like rest`);
      await blank.close();
      const seen = (state) => JSON.stringify(now[state].styles.slice(0, 2));
      assert.equal(new Set(['rest', 'hover', 'focus', 'off'].map(seen)).size, 4);
      assert.equal(seen('off under the mouse'), seen('off'));
      // A state that the app holds has the paint of the real one.
      const page = await draw(browser, 'desktop', '<C.Input label="Name" data-state="hover" /><C.Input label="Name" data-state="focus" />');
      for (const [at, state] of ['hover', 'focus'].entries()) {
        const [box, wash] = await paintOf(page.locator('.caelos-desktop-input__control').nth(at));
        assert.deepEqual([box.color, box.boxShadow, wash.opacity], [now[state].styles[0].color, now[state].styles[0].boxShadow, now[state].styles[1].opacity], state);
      }
      await page.close();
    } finally { await browser.close(); }
  });
}

// ---------------------------------------------------------------- the other cards

test('every example draws, with no message from React', async () => {
  for (const platform of PLATFORMS) {
    const page = await draw(blink, platform, written[platform].results.map((item) => `<section>${exampleJsx(item)}</section>`).join(''));
    assert.equal(await page.locator('section > *').count(), written[platform].results.length, platform);
    assert.deepEqual(page.messages, [], platform);
    await page.close();
  }
});

test('a card with less room: the space decides, not the window', async () => {
  const alert = exampleJsx(written.desktop.results.find(({ name }) => name === 'AlertPermission'));
  const page = await draw(blink, 'desktop', `<div id="wide" style={{ width: 600 }}>${alert}</div><div id="thin" style={{ width: 380 }}>${alert}</div>`);
  const part = (name) => `.caelos-desktop-alert-permission__${name}`;
  // The icon (16px) and its gap (9px).
  assert.equal((await computed(page, `#wide ${part('body')}`, ['paddingLeft'])).paddingLeft, '25px');
  assert.equal((await computed(page, `#thin ${part('body')}`, ['paddingLeft'])).paddingLeft, '0px');
  const key = '.caelos-desktop-button__keyboard-shortcut';
  assert.equal((await computed(page, `#wide ${key}`, ['display'])).display, 'flex');
  assert.equal((await computed(page, `#thin ${key}`, ['display'])).display, 'none');
  assert.deepEqual([(await computed(page, `#wide ${part('allow')}`, ['justifySelf'])).justifySelf, (await computed(page, `#thin ${part('allow')}`, ['justifySelf'])).justifySelf], ['end', 'stretch']);
  assert.equal((await page.$eval('#thin [role=dialog]', (element) => element.getBoundingClientRect().width)), 380);
  // The holding card sets the size and colour of the icon, whatever the order of the two files is.
  assert.deepEqual(Object.values(await computed(page, `#wide ${part('icon')}`, ['width', 'height'])), ['16px', '16px']);
  await page.close();
});

test('a card with a rule on its space takes all the space that the app gives, also in a row', async () => {
  const alert = exampleJsx(written.desktop.results.find(({ name }) => name === 'AlertPermission'));
  // A plain box, a row in the middle, and a grid cell that does not stretch what is in it.
  const around = { block: '', flex: "justifyContent: 'center'", grid: "justifyItems: 'center'" };
  const page = await draw(blink, 'desktop', Object.entries(around).map(([display, more]) => (
    `<div id="${display}" style={{ display: '${display}', width: 500, ${more} }}>${alert}</div>`)).join(''));
  const widths = await Promise.all(Object.keys(around).map((id) => page.$eval(`#${id} [role=dialog]`, (element) => element.getBoundingClientRect().width)));
  assert.deepEqual(widths, [500, 500, 500]);
  await page.close();
});

test('a title with one very long word does not push the rest of the header out of the card', async () => {
  const example = (name) => written.desktop.results.find((result) => result.name === name);
  for (const name of ['AlertPermission', 'AlertQuestion']) {
    for (const width of [360, 780]) {
      const page = await draw(blink, 'desktop', `<div style={{ width: ${width} }}>${exampleJsx(example(name))}</div>`);
      const outside = await page.evaluate((base) => {
        const card = document.querySelector(base);
        const edge = card.getBoundingClientRect().right;
        card.querySelector(`${base}__title`).textContent = 'word_with_no_space_'.repeat(9);
        return [...card.querySelectorAll(`${base}__header > *, ${base}__header button`)].filter((part) => part.getBoundingClientRect().right > edge).map((part) => part.className);
      }, `.${classOf(example(name).card, 'desktop')}`);
      assert.deepEqual(outside, [], `${name} ${width}px`);
      await page.close();
    }
  }
});

test('the holding card wins, whichever file comes first', async () => {
  const names = Object.entries(written.desktop.files).filter(([name]) => name.endsWith('.css')).map(([, text]) => text);
  const page = await blink.newPage();
  const script = await bundle(written.desktop.files, `
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import * as C from '${folder('desktop')}index';
    flushSync(() => createRoot(document.getElementById('app')!).render(<C.Button label="Allow" icon="Plus" size="md" />));
  `, { format: 'iife' });
  for (const order of [names, [...names].reverse()]) {
    await page.setContent(`<!doctype html><style>${tokens}\n${order.join('\n')}</style><div id="app"></div>`);
    await page.addScriptTag({ content: script });
    assert.equal((await computed(page, 'svg', ['width'])).width, '15px');
  }
  await page.close();
});

test('a click leaves no focus look, and the keyboard brings it back', async () => {
  const page = await draw(blink, 'desktop', '<C.Button id="one" label="Save" /><C.Button id="two" label="Send" />');
  const look = () => computed(page, '#one', PAINT);
  const rest = await look();
  await page.click('#one');
  await page.mouse.move(900, 700);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'one', 'the click gave it the focus');
  assert.deepEqual(await look(), rest);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'one');
  assert.notDeepEqual(await look(), rest);
  await page.close();
});

test('a menu row: the highlight shows under the mouse, and is gone while the row is pressed', async () => {
  const page = await draw(blink, 'desktop', '<C.ButtonMenuRow id="row" icon="Pencil" label="Rename" /><C.ButtonMenuRow id="picked" icon="Pencil" label="Rename" selected />');
  const layer = async (id) => (await computed(page, id, ['content'], '::before')).content;
  assert.equal(await layer('#row'), 'none');
  assert.equal(await layer('#picked'), '""');
  await page.hover('#row');
  assert.equal(await layer('#row'), '""');
  assert.equal((await computed(page, '#row', ['isolation'])).isolation, 'isolate');
  await page.mouse.down();
  assert.equal(await layer('#row'), 'none');
  assert.deepEqual(await computed(page, '#row', ['isolation', 'position']), { isolation: 'auto', position: 'static' });
  await page.close();
});

test('the menu on the phone: the setting of the app gives the height, the text and the icons', async () => {
  const menu = written.mobile.results.find(({ name }) => name === 'FlowItemMenu');
  for (const [host, height, text, icon] of [['compact', '44px', '12px', '16px'], ['default', '48px', '16px', '20px'], ['comfortable', '54px', '18px', '24px']]) {
    const page = await draw(blink, 'mobile', `<div style={{ position: 'relative', height: 20, width: 390 }}>${exampleJsx(menu, { host })}</div>`);
    assert.deepEqual(await computed(page, '.caelos-mobile-button-menu-row', ['minHeight', 'fontSize']), { minHeight: height, fontSize: text });
    assert.equal((await computed(page, '.caelos-mobile-button-menu-row svg', ['width'])).width, icon);
    const lines = await page.$$eval('[role=separator]', (all) => all.map((one) => getComputedStyle(one).display));
    assert.deepEqual(lines, ['none', 'block']);
    await page.close();
  }
});

test('glass turns solid for a person who asks for less see-through', async () => {
  const page = await draw(blink, 'desktop', '<C.Button id="one" label="x" data-state="pressed" />');
  assert.match((await computed(page, '#one', ['backdropFilter'])).backdropFilter, /^blur\(19px\) saturate\(1\.25\)$/);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  assert.deepEqual(Object.values(await computed(page, '#one', ['backdropFilter', 'backgroundImage', 'backgroundColor'])), ['none', 'none', 'rgb(22, 22, 39)']);
  await page.close();
});

// ---------------------------------------------------------------- a card that talks to the app

// An app with a message box of its own. It tells the page what it heard. `slow` is an app that does not take the card
// away after the answer.
const APP = `
  const heard = [];
  Object.assign(window, { heard });
  function App({ slow = false }) {
    const [open, setOpen] = useState(true);
    const box = useRef(null);
    const behavior = {
      onAnswer: (answer) => { heard.push(answer); if (!slow) setOpen(false); },
      messageBox: { focus: () => box.current.focus() },
    };
    return <>
      {open ? <C.AlertPermission title="Run it?" behavior={behavior} /> : null}
      <input id="box" ref={box} defaultValue="half a draft" />
    </>;
  }
`;
const CARD = '[role=dialog]';
const told = (page) => page.evaluate(() => ({ heard: window.heard, box: document.querySelector('#box').value, at: document.activeElement.id }));

async function denied(browser) {
  const files = permissionWithDeny();
  const open = (jsx) => draw(browser, 'desktop', jsx, { app: APP, files });
  const deny = (page) => page.getByRole('button', { name: 'Deny' });

  const page = await open('<App />');
  assert.equal(await page.locator('[behavior]').count(), 0);
  await deny(page).click();
  assert.equal(await page.locator(CARD).count(), 0);
  assert.deepEqual(await told(page), { heard: ['deny'], box: 'half a draft', at: 'box' });
  assert.deepEqual(page.messages, []);
  await page.close();

  // The app is slow: the card closes on its own.
  const slow = await open('<App slow />');
  await deny(slow).click();
  assert.equal(await slow.locator(CARD).isVisible(), false);
  assert.deepEqual(await told(slow), { heard: ['deny'], box: 'half a draft', at: 'box' });
  await slow.close();

  // A person who presses twice. The second press lands on the page behind the card.
  const twice = await open('<App slow />');
  await deny(twice).dblclick();
  assert.deepEqual((await told(twice)).heard, ['deny']);
  await twice.close();
}
const DENY = 'Deny on the real Permission card: the app hears it once, the draft stays, the keyboard is in the message box';
test(`Chromium: ${DENY}`, () => denied(blink));
test(`WebKit: ${DENY}`, async () => {
  const browser = await safari();
  try { await denied(browser); } finally { await browser.close(); }
});
