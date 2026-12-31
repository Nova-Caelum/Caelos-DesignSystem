// The look of a card that names none: the shell of a box, the glass of a card that floats, and the Button's look for a
// card that you press. The values are in recipes/defaults.yaml, and Daniel approved them on 2026-12-31.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';

import { writeCard } from '../atelier-engine/lib/card-writer.mjs';
import { isLineGroup } from '../atelier-engine/lib/recipe-data.mjs';
import { FIELD, POPOVER, withCards } from './helpers/new-card.mjs';
import { accepting, audit, blocks, cardNamed, folder, recipes, root, tokens, write } from './helpers/written-cards.mjs';

// The commit hook runs this file in a folder with no node_modules, and there only require finds a package.
const { chromium } = createRequire(import.meta.url)('playwright');
const PLATFORMS = ['desktop', 'mobile'];
const TIERS = { primitives: 1, controls: 2, overlays: 3, patterns: 4, units: 5, regions: 6 };

// A new card for both platforms, with a title in it. `line` is what its root says of its look, and `more` goes in `fixed`.
const sample = ({ family = 'patterns', name = 'sample', line = '', role = 'group', props = 'none', more = '' } = {}) => `id: ${family}.shared.${name}
isVariantOf: none
description: A sample.
tier: ${TIERS[family]}
platform: shared
lifecycle: draft
slots:
  title: { part: title, accepts: [text], min: 1, max: 1 }
props: ${props}
examples:
  default: { title: Saved }
fixed:
  anatomy:
    root: { contains: [title]${line && `, ${line}`} }
    title: {}
${more}  accessibility: { role: ${role} }
`;
const SWITCHES = '{ disabled: { type: boolean, default: false }, success: { type: boolean, default: false } }';
const look = (name) => `{ layerStyle: primitives.shared.layerStyles.${name} }`;
const states = (looks) => `  states: { ${Object.entries(looks).map(([state, name]) => `${state}: ${look(name)}`).join(', ')} }\n`;

// New cards next to the real ones, when the format check accepts them.
function accepted(texts) {
  const from = withCards(texts);
  assert.deepEqual([...from.problems, ...from.findings], []);
  return from;
}
// The style sheet of a card as the real audit lets it be built, so every value in it is open for that platform.
function sheetOf(short, platform, from) {
  const { reasons, files } = write(short, { platform, from, by: audit });
  assert.deepEqual(reasons ?? [], []);
  return Object.entries(files).find(([name]) => name.endsWith('.css'))[1];
}
const built = (text, platform, short = 'sample') => blocks(sheetOf(short, platform, accepted([text])));
const classOf = (platform, part = '') => `.caelos-${platform}-sample${part}`;
const names = (selector) => selector.split(/,\s*(?![^()]*\))/);

// The lines that a part ends with. Every line weighs one class, so the last one wins. `state` is one that is true now, and
// `condition` one that the browser answers with yes.
function lines(css, own, { state, condition } = {}) {
  const active = (selector) => names(selector).some((one) => one === own || (state && one.startsWith(`${own}:where(`) && one.includes(state)));
  return Object.assign({}, ...css.filter(({ around, selector }) => active(selector) && around.every((one) => one === condition)).map((block) => block.lines));
}
const pick = (all, wanted) => Object.fromEntries(Object.keys(wanted).map((name) => [name, all[name]]));
const holds = (all, wanted, message) => assert.deepEqual(pick(all, wanted), wanted, message);

// ---------------------------------------------------------------- what Daniel approved

const surface = (name) => `var(--primitives-shared-surface-${name})`;
const mix = (colour, strength) => `color-mix(in srgb, ${colour} calc(${strength} * 100%), transparent)`;
const shadow = (part) => `var(--base-space-px-0) ${surface(`shadow-elevated-${part}-offset-y`)} ${surface(`shadow-elevated-${part}-blur`)} ${mix(surface('shadow-ink'), surface(`shadow-elevated-${part}-opacity`))}`;
const capped = (margin, limit) => `min(calc(100% - ${margin}), ${limit})`;
const SOLID = { 'background-color': surface('layer-elevated'), 'background-image': 'none', 'backdrop-filter': 'none' };
const BOX = {
  border: `var(--base-border-px-1) solid ${mix(surface('hairline-color'), surface('hairline-alpha'))}`,
  'border-radius': surface('card-radius'),
  'box-shadow': `${shadow('wide')}, ${shadow('close')}`,
  padding: 'var(--primitives-shared-spacing-inset-default)',
  display: 'flex',
  'flex-direction': 'column',
  gap: 'var(--primitives-shared-spacing-stack)',
  margin: 'var(--base-space-px-0)',
  width: capped('var(--base-space-px-0)', 'var(--base-size-px-780)'),
  'margin-left': 'auto',
  'margin-right': 'auto',
};
const NO_WIDTH = { width: undefined, 'margin-left': undefined, 'margin-right': undefined };
const NO_BOX = {
  'background-color': 'transparent', 'background-image': 'none', 'backdrop-filter': 'none', border: 'none', 'border-radius': undefined,
  'box-shadow': 'none', padding: 'var(--base-space-px-0)', display: 'block', 'flex-direction': undefined, gap: 'var(--base-space-px-0)', ...NO_WIDTH,
};
const GLASS = {
  'background-color': mix('var(--primitives-shared-glass-body)', 'var(--primitives-shared-glass-base-alpha)'),
  'background-image': /^linear-gradient\(.*--primitives-shared-glass-tint-ink/,
  'backdrop-filter': /^blur\(.*--primitives-shared-glass-blur.*saturate\(/,
};
const FALLBACK = { 'background-color': 'var(--primitives-shared-glass-body)', 'background-image': 'none', 'backdrop-filter': 'none' };
const CONDITIONS = ['@media (prefers-reduced-transparency: reduce)', '@supports not (backdrop-filter: none)'];
const isGlass = (all) => { for (const [name, value] of Object.entries(GLASS)) (value instanceof RegExp ? assert.match : assert.equal)(all[name], value); };

const PRESS = {
  desktop: {
    height: 'var(--base-size-px-32)', padding: 'var(--base-space-px-8) var(--base-space-px-16)', 'border-radius': 'var(--base-radius-px-10)',
    'font-size': 'var(--base-type-size-px-13)', 'line-height': 'var(--base-type-line-px-19-5)',
  },
  mobile: {
    height: 'var(--base-size-px-44)', padding: 'var(--base-space-px-8) var(--base-space-px-15)', 'border-radius': 'var(--base-radius-md)',
    'font-size': 'var(--primitives-shared-typography-size-mobile-label)', 'line-height': 'var(--primitives-shared-typography-line-mobile-label)',
  },
};
const PRESS_BOTH = {
  display: 'inline-flex', 'align-items': 'center', 'justify-content': 'center', 'white-space': 'nowrap', gap: 'var(--base-space-px-8)',
  border: 'var(--base-border-px-1) solid transparent', ...NO_WIDTH,
};
// How a selector says each state.
const STATE = { hover: ':hover', focus: ':focus-visible', pressed: ':active', success: '[data-success]', disabled: ':where(:disabled)' };

// ---------------------------------------------------------------- the shell

for (const platform of PLATFORMS) {
  for (const family of ['patterns', 'units', 'regions']) {
    test(`${family}, ${platform}: a card that names no look gets the solid shell on its root, and its inner parts get nothing`, () => {
      const css = built(sample({ family }), platform);
      holds(lines(css, classOf(platform)), { ...SOLID, ...BOX });
      holds(lines(css, classOf(platform, '__title')), NO_BOX);
    });
  }

  test(`overlays, ${platform}: a card that names no look gets the shell in glass, and both fallbacks of the glass`, () => {
    const css = built(sample({ family: 'overlays' }), platform);
    const own = lines(css, classOf(platform));
    isGlass(own);
    holds(own, BOX);
    for (const condition of CONDITIONS) holds(lines(css, classOf(platform), { condition }), { ...FALLBACK, ...BOX }, condition);
    holds(lines(css, classOf(platform, '__title')), NO_BOX);
  });

  test(`${platform}: a line of the card wins over the same line of the shell, and the other lines stay`, () => {
    const own = 'background-color: "{sys.color.elevated-2}", display: grid, padding: "{base.space.px-8}"';
    const mine = { 'background-color': 'var(--sys-color-elevated-2)', display: 'grid', padding: 'var(--base-space-px-8)' };
    holds(lines(built(sample({ line: own }), platform), classOf(platform)), { ...SOLID, ...BOX, ...mine });
    const glass = built(sample({ family: 'overlays', line: own }), platform);
    // Also when the browser takes the fallback of the glass.
    for (const condition of [undefined, ...CONDITIONS]) holds(lines(glass, classOf(platform), { condition }), { ...BOX, ...mine });
  });

  test(`${platform}: a card with a layerStyle on its root gets no shell, and plain is the look for a card that wants no box`, () => {
    for (const family of ['overlays', 'patterns', 'units', 'regions']) {
      const css = built(sample({ family, line: 'layerStyle: primitives.shared.layerStyles.ink-rest' }), platform);
      holds(lines(css, classOf(platform)), NO_BOX, family);
      const plain = built(sample({ family, line: 'layerStyle: primitives.shared.layerStyles.plain' }), platform);
      holds(lines(plain, classOf(platform)), { ...NO_BOX, color: 'var(--primitives-shared-typography-tone-default)' }, family);
    }
  });

  test(`${platform}: a control that you do not press and a primitive get nothing`, () => {
    for (const family of ['controls', 'primitives']) holds(lines(built(sample({ family }), platform), classOf(platform)), NO_BOX, family);
  });
}

test('a text field, which is a control, gets nothing: the Input of the repository and a new one', () => {
  const file = `${folder('desktop')}Input.css`;
  holds(lines(blocks(readFileSync(path.join(root, file), 'utf8')), '.caelos-desktop-input'), NO_BOX);
  assert.equal(write('input', { by: audit }).files['Input.css'], readFileSync(path.join(root, file), 'utf8'));
  const [, short] = /^id: controls\.shared\.(.+)$/m.exec(FIELD);
  holds(lines(built(FIELD, 'desktop', short), `.caelos-desktop-${short}`), NO_BOX);
});

test('a card that names glass itself is written as it was', () => {
  const text = POPOVER.replace('top: undecided', 'top: "{base.space.px-0}"').replace('right: 0', 'right: "{base.space.px-0}"').replace('      z-index: undecided\n', '')
    .replace('width: undecided', 'width: 100%').replace('      backdrop-filter: undecided\n', '').replace('"{primitives.shared.foundation.separator.thickness} solid {primitives.shared.foundation.separator.ink}"', 'none')
    .replace('padding-top: 0', 'padding-top: "{base.space.px-0}"');
  const from = withCards([text]);
  const css = blocks(write('Popover', { platform: 'mobile', from }).files['Popover.css']);
  holds(lines(css, '.caelos-mobile-popover'), { border: 'none', 'box-shadow': 'none', display: 'grid', 'flex-direction': undefined });
});

// ---------------------------------------------------------------- the platform of a group

test('a group of the defaults for one platform gives its lines there, and none on the other', () => {
  const samples = [sample({ name: 'solid' }), sample({ family: 'overlays', name: 'glass' }), sample({ family: 'controls', name: 'press', role: 'button', props: SWITCHES })];
  const defaults = readFileSync(path.join(root, 'recipes/defaults.yaml'), 'utf8');
  const sheets = (change) => {
    const from = withCards(samples, { change });
    return { from, ...Object.fromEntries(PLATFORMS.map((platform) => [platform, ['solid', 'glass', 'press'].map((name) => sheetOf(name, platform, from)).join('\n')])) };
  };
  const today = sheets({});
  for (const group of ['text', 'surface', 'spacing', 'shell', 'filling', 'floating', 'press', 'press-looks']) {
    const line = `    - "${group} > platform"\n`;
    const marked = (word) => sheets({
      'defaults.yaml': (text) => text.replace(new RegExp(`^(${group}:.*\\n)(?:  platform:.*\\n)?`, 'm'), `$1  platform: ${word}\n`),
      'pieces.yaml': (text) => (text.includes(line) ? text : text.replace('  defaults:\n', `  defaults:\n${line}`)),
    });
    const both = marked('shared');
    assert.deepEqual([both.from.findings, both.desktop, both.mobile], [[], today.desktop, today.mobile], `${group}: shared`);
    // The defaults with nothing in that group.
    const without = sheets({ 'defaults.yaml': () => defaults.replace(new RegExp(`^${group}:.*\\n(?:  .*\\n)+`, 'm'), `${group}: {}\n`) });
    // A group with a line that a phone rule changes cannot be for the desktop only: the format check refuses that.
    const phoneRule = new RegExp(`^  - \\{ id: .* ${group}: \\{`, 'm').test(defaults);
    for (const [here, other] of [['mobile', 'desktop'], ...(phoneRule ? [] : [PLATFORMS])]) {
      const one = marked(here);
      assert.deepEqual(one.from.findings, [], `${group}: ${here}`);
      assert.equal(one[here], today[here], `${group}: ${here} on ${here}`);
      assert.equal(one[other], without[other], `${group}: ${here} on ${other}`);
      assert.notEqual(one[other], today[other], `${group}: it has lines on ${other} today`);
    }
  }
});

// A button on the phone, with some texts of the defaults changed. It goes the whole way: the files, the loader, the CSS.
const phonePress = (...changes) => {
  const swap = (name) => (text) => changes.filter(([file]) => file === name).reduce((now, [, from, to]) => {
    assert.ok(now.includes(from), from);
    return now.replace(from, to);
  }, text);
  const changed = withCards([sample({ family: 'controls', role: 'button', props: SWITCHES })], {
    change: { 'defaults.yaml': swap('defaults'), 'pieces.yaml': swap('pieces') },
  });
  assert.deepEqual([...changed.problems, ...changed.findings], []);
  return sheetOf('sample', 'mobile', changed);
};
const PHONE_PRESSED = 'pressed: { layerStyle: primitives.shared.layerStyles.glass-pressed, height: "{base.size.px-42}" }';

test('a phone rule with one line for the look of a state keeps the other lines of that look', () => {
  assert.equal(phonePress(['defaults', PHONE_PRESSED, 'pressed: { height: "{base.size.px-42}" }']), phonePress());
});

test('a phone rule changes one line at any depth, and keeps the lines next to it', () => {
  const deep = (rule) => phonePress(
    ['defaults', 'height: "{base.space.px-30}" }', 'height: "{base.space.px-30}", "::before": { width: "{base.size.px-32}", height: "{base.size.px-32}" } }'],
    ['pieces', '    - "press-looks > pressed > height"\n', '    - "press-looks > pressed > ::before > height"\n    - "press-looks > pressed > ::before > width"\n    - "press-looks > pressed > height"\n'],
    ['defaults', PHONE_PRESSED, `pressed: { "::before": { ${rule} } }`],
  );
  const one = deep('height: "{base.size.px-42}"');
  assert.match(one, /::before \{[^}]*height: var\(--base-size-px-42\);/);
  assert.equal(one, deep('width: "{base.size.px-32}", height: "{base.size.px-42}"'));
});

// The loader writes a shape as one text, and the rule replaces that text.
test('a phone rule replaces a value with a shape whole', () => {
  const four = phonePress(['defaults', 'padding: { shape: sides-2, block: "{base.space.px-8}", inline: "{base.space.px-15}" }',
    'padding: { shape: sides-4, top: "{base.space.px-1}", right: "{base.space.px-2}", bottom: "{base.space.px-3}", left: "{base.space.px-4}" }']);
  const today = phonePress();
  const sides = (...values) => `padding: ${values.map((value) => `var(--base-space-px-${value})`).join(' ')};`;
  assert.ok(today.includes(sides(8, 15)));
  assert.equal(four, today.replaceAll(sides(8, 15), sides(1, 2, 3, 4)));
});

// ---------------------------------------------------------------- the width of the shell, in a real browser

test('the box fills the space around it, stops at 780px and stays in the middle, and each line of a card wins', async (t) => {
  const SIDE = 12;
  const OWN = 24;
  const SMALL = 'width: fit-content';
  const cards = {
    solid: {},
    glass: { family: 'overlays' },
    narrow: { line: 'max-width: "{base.size.px-460}"' },
    margin: { line: `margin: "{base.space.px-${OWN}}"` },
    left: { line: `margin-left: "{base.space.px-${OWN}}"` },
    // A card with a width of its own does not fill its space, so it stands where the page or the card around it puts it.
    small: { line: SMALL },
    'column-end': { line: `${SMALL}, align-self: flex-end` },
    'grid-end': { line: `${SMALL}, justify-self: end` },
    full: { line: 'width: 100%' },
    shaped: { line: 'margin: "{base.space.px-12}", width: { shape: width-capped, margin: "{base.space.px-24}", limit: "{base.size.px-780}" }' },
  };
  // Two cards that each hold one of these and say its place.
  const holds = (name, held, says) => sample({ family: 'units', name, line: 'layerStyle: primitives.shared.layerStyles.plain, display: flex, flex-direction: column' })
    .replace('accepts: [text]', `accepts: [component:patterns.shared.${held}]`)
    .replace('    title: {}', `    title: { component: patterns.shared.${held}, ${says} }`);
  const holders = { 'holds-solid': `margin-left: "{base.space.px-${OWN}}"`, 'holds-small': 'align-self: flex-end' };
  const from = accepted([
    ...Object.entries(cards).map(([name, says]) => sample({ name, ...says })),
    ...Object.entries(holders).map(([name, says]) => holds(name, name.slice('holds-'.length), says)),
  ]);

  const box = (platform, name, id = name, part = '') => (
    `<div id="${platform}-${id}" class="caelos-${platform}-${name} ${part}"><div class="caelos-${platform}-${name}__title">Saved</div></div>`);
  const place = (style, ...inside) => `<div style="${style}; padding: 0 ${SIDE}px">${inside.join('')}</div>`;
  const body = PLATFORMS.flatMap((platform) => [
    ...['solid', 'glass', 'narrow', 'margin', 'left', 'small', 'full', 'shaped'].map((name) => place('display: block', box(platform, name))),
    ...['solid', 'glass'].map((name) => place('display: flex', box(platform, name, `${name}-row`))),
    place('display: flex', box(platform, 'small', 'row-first'), box(platform, 'small', 'row-second')),
    place('display: flex; flex-direction: column', box(platform, 'column-end')),
    place('display: grid', box(platform, 'grid-end')),
    ...Object.keys(holders).map((name) => (
      place('display: block', `<div class="caelos-${platform}-${name}">${box(platform, name.slice('holds-'.length), name, `caelos-${platform}-${name}__title`)}</div>`))),
  ]).join('');
  // The holders come first, so that they do not win by their place in the sheet.
  const sheet = [...Object.keys(holders), ...Object.keys(cards)].flatMap((name) => PLATFORMS.map((platform) => sheetOf(name, platform, from))).join('\n');

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><style>${tokens}\n${sheet}\nbody { margin: 0 }</style>${body}`);
  for (const [wide, high] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width: wide, height: high });
    // Where each box starts, and how wide it is.
    const found = Object.fromEntries(await page.$$eval('[id]', (all) => all.map((one) => {
      const at = one.getBoundingClientRect();
      return [one.id, [Math.round(at.left), Math.round(at.width)]];
    })));
    const space = wide - 2 * SIDE;
    const fills = Math.min(space, 780);
    const middle = (size) => [Math.round(SIDE + (space - size) / 2), size];
    for (const platform of PLATFORMS) {
      const [, words] = found[`${platform}-small`];
      assert.ok(words < 150, `${platform} ${wide}: as small as its words, ${words}`);
      const end = [wide - SIDE - words, words];
      const wanted = {
        solid: middle(fills), glass: middle(fills), 'solid-row': middle(fills), 'glass-row': middle(fills), narrow: middle(Math.min(space, 460)),
        margin: [SIDE + OWN, fills], left: [SIDE + OWN, fills], 'holds-solid': [SIDE + OWN, fills],
        small: [SIDE, words], 'row-first': [SIDE, words], 'row-second': [SIDE + words, words],
        'column-end': end, 'grid-end': end, 'holds-small': end,
        full: [SIDE, space], shaped: [2 * SIDE, Math.min(space - 2 * SIDE, 780)],
      };
      assert.deepEqual(Object.fromEntries(Object.keys(wanted).map((name) => [name, found[`${platform}-${name}`]])), wanted, `${platform} ${wide}`);
    }
  }
});

// ---------------------------------------------------------------- the shell under the states of a card

const QUIET = { default: 'ink-rest', hover: 'cloud-engaged', focus: 'cloud-engaged', pressed: 'ink-pressed' };

test('a look of a state that says no background gives back the one of the shell', () => {
  const css = built(sample({ more: states(QUIET) }), 'desktop');
  holds(lines(css, classOf('desktop')), { ...SOLID, ...BOX });
  holds(lines(css, classOf('desktop'), { state: STATE.pressed }), { ...SOLID, ...BOX });
  assert.match(lines(css, classOf('desktop'), { state: STATE.hover })['background-color'], /cloud-body/);
});

test('a card that floats keeps both fallbacks of its glass under the states that say no background', () => {
  const css = built(sample({ family: 'overlays', more: states(QUIET) }), 'desktop');
  for (const state of [undefined, STATE.pressed]) {
    isGlass(lines(css, classOf('desktop'), { state }));
    for (const condition of CONDITIONS) holds(lines(css, classOf('desktop'), { state, condition }), FALLBACK, `${state} ${condition}`);
  }
  // A look with a background of its own keeps it.
  for (const condition of CONDITIONS) assert.match(lines(css, classOf('desktop'), { state: STATE.hover, condition })['background-color'], /cloud-body/);
});

test('a background of a card that floats stays under its states, also when the browser takes a fallback of the glass', () => {
  const css = built(sample({ family: 'overlays', line: 'background-color: "{sys.color.elevated-2}"', more: states(QUIET) }), 'desktop');
  for (const state of [undefined, STATE.pressed]) {
    for (const condition of [undefined, ...CONDITIONS]) {
      holds(lines(css, classOf('desktop'), { state, condition }), { 'background-color': 'var(--sys-color-elevated-2)' }, `${state} ${condition}`);
    }
  }
});

// ---------------------------------------------------------------- something you press

// What the signed Button shows for its tonal variant, in one state. Its other variants, its sizes and its danger are left out.
const TONAL = ':where([data-variant="tonal"]:not([data-danger]))';
const tonal = (platform, state) => lines(blocks(write('button', { platform }).files['Button.css'])
  .map((block) => ({ ...block, selector: block.selector.replace(TONAL, '') }))
  .filter(({ selector }) => !/data-(variant|size|danger|is-label)/.test(selector)), `.caelos-${platform}-button`, { state });
const LOOK = ['color', 'background-color', 'background-image', 'backdrop-filter', 'box-shadow', 'text-shadow', 'text-decoration-line'];
const looks = (all) => Object.fromEntries(LOOK.map((name) => [name, all[name]]));

for (const platform of PLATFORMS) {
  test(`${platform}: a card that you press, with no look and no states, is the tonal Button at rest and in each of its states`, () => {
    for (const family of ['controls', 'patterns']) {
      const css = built(sample({ family, role: 'button', props: SWITCHES }), platform);
      const at = (state) => lines(css, classOf(platform), { state });
      holds(at(), { ...PRESS_BOTH, ...PRESS[platform], 'flex-direction': undefined }, family);
      for (const state of [undefined, STATE.focus, STATE.pressed, STATE.success, STATE.disabled]) assert.deepEqual(looks(at(state)), looks(tonal(platform, state)), `${family} ${state}`);
      assert.match(at(STATE.focus)['box-shadow'], /recipes-focus-glow-ink/);
      // A finger or a mouse that holds it down sees it get smaller, as the Button does.
      assert.equal(at(STATE.pressed).height, platform === 'mobile' ? 'var(--base-size-px-42)' : 'var(--base-space-px-30)');
      assert.equal(at(STATE.focus).height, PRESS[platform].height);
      const hover = css.filter(({ selector }) => selector.includes(':hover'));
      if (platform === 'mobile') assert.deepEqual(hover, [], 'a phone has no hover');
      else assert.deepEqual(looks(at(STATE.hover)), looks(tonal(platform, STATE.hover)));
      for (const condition of CONDITIONS) holds(lines(css, classOf(platform), { state: STATE.pressed, condition }), FALLBACK, condition);
      holds(lines(css, classOf(platform, '__title')), NO_BOX);
    }
  });

  test(`${platform}: a card that you press gets no look for a state that it does not have`, () => {
    const css = built(sample({ family: 'controls', role: 'button' }), platform);
    const text = css.map(({ selector }) => selector).join('\n');
    assert.doesNotMatch(text, /data-success/);
    // The cursor of every button is the only line for it.
    assert.deepEqual(css.filter(({ selector }) => selector.endsWith(':where(:disabled)')).map((block) => block.lines), [{ cursor: 'not-allowed' }]);
    const one = built(sample({ family: 'controls', role: 'button', props: '{ disabled: { type: boolean, default: false } }' }), platform);
    assert.deepEqual(looks(lines(one, classOf(platform), { state: STATE.disabled })), looks(tonal(platform, STATE.disabled)));
    assert.doesNotMatch(one.map(({ selector }) => selector).join('\n'), /data-success/);
  });

  test(`${platform}: a line of a card that you press wins in every state`, () => {
    const css = built(sample({ family: 'controls', role: 'button', props: SWITCHES, line: 'height: "{base.size.px-16}", color: "{sys.color.danger}"' }), platform);
    for (const state of [undefined, ...Object.values(STATE)]) holds(lines(css, classOf(platform), { state }), { height: 'var(--base-size-px-16)', color: 'var(--sys-color-danger)' }, state);
  });

  test(`${platform}: a card that you press gets nothing when it has states or a layerStyle, plain too`, () => {
    for (const family of ['controls', 'patterns']) {
      const own = built(sample({ family, role: 'button', more: states({ default: 'ink-rest', hover: 'ink-engaged', focus: 'ink-engaged', pressed: 'ink-pressed' }) }), platform);
      holds(lines(own, classOf(platform)), { ...NO_BOX, height: undefined }, family);
      for (const name of ['ink-rest', 'plain']) {
        const css = built(sample({ family, role: 'button', line: `layerStyle: primitives.shared.layerStyles.${name}` }), platform);
        for (const state of [undefined, STATE.pressed]) holds(lines(css, classOf(platform), { state }), { ...NO_BOX, height: undefined }, name);
      }
    }
  });
}

// ---------------------------------------------------------------- a block in a group that every card gets

const MOTION = '@media (prefers-reduced-motion: reduce)';
const NO_BLUR = '@supports not (backdrop-filter: none)';
// One line of each kind, each with its own link, and where that link has to arrive.
const step = (name) => `{base.opacity.fraction-${name}}`;
const DEEP = {
  opacity: step('0-05'), '::before': { opacity: step('0-07') },
  [MOTION]: { opacity: step('0-15'), '::before': { opacity: step('0-18') } }, [NO_BLUR]: { opacity: step('0-23') },
};
const arrives = (name, around, layer = '') => [`var(--base-opacity-fraction-${name})`, around, layer];
const ARRIVES = [
  arrives('0-05', []), arrives('0-07', [], '::before'), arrives('0-15', [MOTION]), arrives('0-18', [MOTION], '::before'), arrives('0-23', [NO_BLUR]),
];

test('a group that every card gets takes a block at any depth, on every part that it goes to and in the states', () => {
  const made = accepted([
    sample({ family: 'controls', name: 'own-states', role: 'button', more: states({ default: 'ink-rest', hover: 'ink-engaged', focus: 'ink-engaged', pressed: 'ink-pressed' }) }),
    sample({ family: 'controls', name: 'no-states', role: 'button' }),
    sample({ name: 'own-look', line: 'layerStyle: primitives.shared.layerStyles.plain' }),
  ]);
  // Only the hover and focus looks set `opacity`, so the pressed look brings back the one of the group, with its blocks.
  const color = { color: '{sys.color.danger}' };
  const engaged = { ...color, opacity: step('1'), '::before': { opacity: step('1') } };
  const looks = { rest: color, engaged, pressed: color };
  const lib = new Map(made.lib);
  for (const [name, one] of Object.entries(looks)) lib.set(`primitives.shared.layerStyles.ink-${name}`, { look: one });
  const press = { default: 'rest', hover: 'engaged', focus: 'engaged', pressed: 'pressed' };
  const cssWith = (short, group, more) => {
    const defaults = structuredClone(recipes.defaults);
    Object.assign(defaults[group], more);
    defaults['press-looks'] = Object.fromEntries(Object.entries(press).map(([state, name]) => [state, { layerStyle: `primitives.shared.layerStyles.ink-${name}` }]));
    const from = { ...made, lib, defaults };
    const { reasons, files } = writeCard(cardNamed(short, from), { recipes: from, platform: 'desktop', audit: accepting() });
    assert.deepEqual(reasons ?? [], []);
    return Object.entries(files).find(([name]) => name.endsWith('.css'))[1];
  };
  // Which groups every card gets, and on which parts: a plain line of the group shows it on a card with its own look.
  const everyCard = Object.keys(recipes.defaults).filter(isLineGroup).flatMap((group) => {
    const found = blocks(cssWith('own-look', group, { 'scroll-margin-top': '{base.space.px-19}' })).find((block) => 'scroll-margin-top' in block.lines);
    return found ? [{ group, parts: names(found.selector).map((one) => one.replace('-own-look', '')) }] : [];
  });
  assert.ok(everyCard.some(({ parts }) => parts.length > 1), 'no group goes to more than one part');
  assert.ok(everyCard.some(({ parts }) => parts.length === 1), 'no group goes to the root only');

  for (const { group, parts } of everyCard) {
    for (const short of ['own-states', 'no-states']) {
      const text = cssWith(short, group, DEEP);
      assert.doesNotMatch(text, /\[object/, group);
      const css = blocks(text);
      const own = parts.map((one) => one.replace('caelos-desktop', `caelos-desktop-${short}`));
      for (const [value, around, layer] of ARRIVES) {
        const where = `${short}: ${group}, ${[...around, layer || 'the part'].join(' ')}`;
        const [first] = css.filter(({ lines }) => lines.opacity === value);
        assert.ok(first, where);
        assert.deepEqual([first.around, names(first.selector)], [around, own.map((one) => one + layer)], where);
        const pressed = css.filter(({ selector, lines }) => selector.includes(':active') && selector.endsWith('::before') === Boolean(layer) && lines.opacity === value);
        assert.deepEqual(pressed.map((block) => block.around), [around], `pressed, ${where}`);
      }
    }
  }
});

// ---------------------------------------------------------------- the list

const listed = (change) => withCards([], { change: { 'defaults.yaml': change } }).findings;
const lineOf = (text, part) => text.slice(0, text.indexOf(part)).split('\n').length;

test('a look that is not there is refused in the defaults, with its line', () => {
  let line;
  const found = listed((text) => {
    line = lineOf(text, 'primitives.shared.glass');
    return text.replace('primitives.shared.glass', 'primitives.shared.glas');
  });
  assert.deepEqual(found.map((one) => [one.file, one.line]), [['defaults.yaml', line]]);
  assert.match(found[0].message, /There is no look or shared piece named "primitives\.shared\.glas"/);
});

test('a rule for one platform changes only lines that a new group has', () => {
  const found = listed((text) => text.replace('press: { height:', 'press: { zz: "{base.size.px-44}", height:'));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /changes "press zz", which is not a line of the defaults/);
});
