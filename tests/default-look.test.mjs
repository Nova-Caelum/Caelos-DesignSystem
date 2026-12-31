// The look of a card that names none: the shell of a box, the glass of a card that floats, and the Button's look for a
// card that you press. The values are in recipes/defaults.yaml, and Daniel approved them on 2026-12-31.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { FIELD, POPOVER, withCards } from './helpers/new-card.mjs';
import { audit, blocks, folder, root, write } from './helpers/written-cards.mjs';

const PLATFORMS = ['desktop', 'mobile'];
const TIERS = { primitives: 1, controls: 2, overlays: 3, patterns: 4, units: 5, regions: 6 };

// A new card for both platforms, with a title in it. `line` is what its root says of its look, and `more` goes in `fixed`.
const sample = ({ family = 'patterns', line = '', role = 'group', props = 'none', more = '' } = {}) => `id: ${family}.shared.sample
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

// The style sheet of a sample as the real audit lets it be built, so every value in it is open for that platform.
function built(text, platform, short = 'sample') {
  const from = withCards([text]);
  assert.deepEqual([...from.problems, ...from.findings], []);
  const { reasons, files } = write(short, { platform, from, by: audit });
  assert.deepEqual(reasons ?? [], []);
  return blocks(Object.entries(files).find(([name]) => name.endsWith('.css'))[1]);
}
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
};
const NO_BOX = {
  'background-color': 'transparent', 'background-image': 'none', 'backdrop-filter': 'none', border: 'none', 'border-radius': undefined,
  'box-shadow': 'none', padding: 'var(--base-space-px-0)', display: 'block', 'flex-direction': undefined, gap: 'var(--base-space-px-0)',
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
  border: 'var(--base-border-px-1) solid transparent',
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
