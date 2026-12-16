// The mobile recipe grammar: what a mobile recipe may hold (parts, states and
// sample actions), each rule with an accept case and a refusal with its reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observeCascade } from '../atelier-engine/lib/openeasel-cascade.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';
import { grammar } from '../atelier-engine/lib/openeasel-platform.mjs';
import { resolveV2 } from '../atelier-engine/lib/openeasel-portable.mjs';
import { resolve } from '../atelier-engine/lib/openeasel.mjs';
import { generateComponent, readCatalog } from '../atelier-engine/steps/openeasel-template.mjs';
import {
  alert, alertBindings, alertStyles, overline, overlineBindings, overlineStyles, withRulings,
} from './fixtures/openeasel-mobile.mjs';
import { choices } from './fixtures/openeasel-portable.mjs';
import { standard } from './fixtures/openeasel-views.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';

const mobileOf = recipe => ({ ...structuredClone(recipe), platform: 'mobile' });
// The desktop choices recipe without its hover-only hint, as a mobile parent.
function mobileChoices() {
  const recipe = mobileOf(choices);
  delete recipe.root.children[0].title;
  return recipe;
}

function request(recipe, styles, bindings, catalog) {
  const gate = { catalog: hash(catalog), bindings: hash(bindings), parents: hash({}), status: 'clean',
    structure: hash(recipe.root) };
  return { ir: { recipe, styles, gate }, catalog, bindings };
}


const practice = {
  id: 'practice', version: 1, platform: 'mobile',
  root: { id: 'n1', tag: 'nav', bindings: ['name'], children: [
    { id: 'n2', tag: 'button', repeat: 'items', key: 'item.id', bindings: ['disabled', 'activate'],
      text: 'item.label', children: [] },
  ] },
};

test('one table holds each platform: mobile keeps every desktop state and action but hover', () => {
  assert.deepEqual(grammar.mobile.states, grammar.desktop.states.filter(state => state !== 'hover'));
  assert.deepEqual(grammar.mobile.actions, ['focus', 'press']);
  assert.deepEqual(grammar.desktop.actions, ['hover', 'focus', 'press']);
});

test('platform rule: mobile and desktop recipes resolve; shared or unknown is refused with the reason', () => {
  assert.equal(resolveV2(overline).platform, 'mobile');
  assert.equal(resolveV2(alert).platform, 'mobile');
  assert.equal(resolveV2(choices).platform, 'desktop');
  assert.equal(resolve(practice).id, 'n1');
  assert.throws(() => resolveV2({ ...overline, platform: 'shared' }), /portable: platform shared cannot be generated; a shared recipe is generated once per platform/);
  assert.throws(() => resolveV2({ ...overline, platform: 'tablet' }), /platform "tablet" is not a generation platform; declare desktop or mobile/);
  assert.throws(() => resolve({ ...practice, platform: 'shared' }), /a shared recipe is generated once per platform/);
});

test('platform rule: a mobile recipe cannot reuse a desktop parent', () => {
  const child = { version: 2, id: 'mobile-choices', platform: 'mobile', parent: 'choices', delta: { variant: 'quiet' } };
  assert.throws(() => resolveV2(child, new Map([['choices', choices]])), /parent choices has platform desktop; a mobile recipe cannot reuse it/);
  assert.equal(resolveV2(child, new Map([['choices', mobileChoices()]])).id, 'mobile-choices');
});

test('part rule: a mobile part has no hover-only title; desktop keeps it', () => {
  assert.throws(() => resolveV2(mobileOf(choices)), /n2\.title: title shows only on hover and a touch screen has no pointer resting on a part/);
  assert.equal(resolveV2(mobileChoices()).platform, 'mobile');
  const hinted = structuredClone(practice);
  hinted.root.children[0].bindings.push('title');
  assert.throws(() => resolve(hinted), /n2: title shows only on hover/);
  assert.doesNotThrow(() => resolve({ ...hinted, platform: 'desktop' }));
});

test('state rule: a mobile binding may use pressed and focus but never hover', () => {
  const { catalog } = scoped(); // every dependency states shared
  const recipe = structuredClone(practice);
  const styles = [{ node: 'n2', role: '{ink.shared.title}' }];
  const bind = state => [{ part: 'n2', state, property: 'color', pointer: '/styles/0/role', purpose: '/purposes/title' }];
  for (const state of ['default', 'pressed', 'focus', 'disabled']) {
    const result = generate(request(recipe, styles, bind(state), catalog));
    assert.equal(result.status, 'clean', state);
  }
  assert.match(generate(request(recipe, styles, bind('pressed'), catalog)).files['components.css'], /:active\{color:var\(--ink-shared-title\)\}/);
  assert.throws(() => generate(request(recipe, styles, bind('hover'), catalog)),
    /unsupported binding 0: hover is not a mobile state; a touch screen has no pointer resting on a part, so bind pressed or focus/);
  assert.equal(generate(request({ ...recipe, platform: 'desktop' }, styles, bind('hover'), catalog)).status, 'clean');
});

test('token rule: a mobile recipe that names a desktop-only value is refused as a platform mismatch', () => {
  const catalog = readCatalog();
  const result = generateComponent({ name: 'Alert', recipe: alert,
    styles: [{ node: 'title', role: '{overlays.shared.alert.title-size}' }],
    bindings: [{ part: 'title', state: 'default', property: 'font-size', pointer: '/styles/0/role' }] },
  { platform: 'mobile', catalog });
  assert.equal(result.status, 'refused');
  assert.ok(result.reasons.includes('platform-mismatch {overlays.shared.alert.title-size} (error)'), result.reasons.join('\n'));
});

test('Overline and Alert mobile generate once their tokens state a platform and their roles a purpose', () => {
  for (const [name, recipe, styles, rows] of [['Overline', overline, overlineStyles, overlineBindings],
    ['Alert', alert, alertStyles, alertBindings]]) {
    const { catalog, bindings } = withRulings(readCatalog(), styles, rows);
    const result = generateComponent({ name, recipe, styles, bindings }, { platform: 'mobile', catalog });
    assert.equal(result.status, 'clean', `${name}: ${result.reasons?.join('; ')}`);
    assert.equal(result.manifest.platform, 'mobile');
    assert.deepEqual(Object.keys(result.files).sort(), ['components.css', 'components.d.ts', 'components.js']);
  }
});

test('on the real catalog, mobile generation is refused until canon values state their platform and purpose', () => {
  const catalog = readCatalog();
  const result = generateComponent({ name: 'Overline', recipe: overline, styles: overlineStyles,
    bindings: overlineBindings }, { platform: 'mobile', catalog });
  assert.equal(result.status, 'refused');
  assert.deepEqual(result.reasons.sort(), [
    'missing-purpose bar (review)',
    'missing-purpose item (review)',
    'unknown-platform {base.color.text-supporting} (incomplete)',
    'unknown-platform {base.color.text-tertiary} (incomplete)',
    'unknown-platform {sys.color.text-supporting} (incomplete)',
    'unknown-platform {sys.color.text-tertiary} (incomplete)',
  ]);
});

const button = (style) => ({ id: 'tap', width: standard.width, height: standard.height,
  root: { tag: 'div', part: 'host', children: [{ tag: 'button', part: 'cta', attrs: { type: 'button', class: 'cta' }, text: 'Go' }] },
  ...style });
// One colour per state, the way the cascade tests probe which rule a sample shows.
const files = { 'a.css': '.cta { color: navy; } .cta:active { color: maroon; } .cta:hover { color: green; } .cta:focus-visible { color: teal; }' };

test('action rule: a mobile sample may press or focus; hover is refused with the reason', async () => {
  await assert.rejects(observeCascade({ platform: 'mobile', files, order: ['a.css'],
    samples: [button({ action: { type: 'hover', part: 'cta' } })] }),
  /Unsupported sample action: hover is not a mobile sample action; a touch screen has no pointer resting on a part, so sample press or focus/);
  const result = await observeCascade({ platform: 'mobile', files, order: ['a.css'],
    samples: [button({ id: 'press', action: { type: 'press', part: 'cta' } }),
      button({ id: 'focus', action: { type: 'focus', part: 'cta' } })] });
  if (result.gaps.some(gap => gap.reason === 'Chromium unavailable')) return;
  const winner = sample => result.rows.find(row => row.sample === sample && row.part === 'cta' && row.status === 'winner');
  assert.equal(winner('press').selectors[0], '.cta:active', 'a touch press shows the :active rule, not :hover');
  assert.equal(winner('focus').selectors[0], '.cta:focus-visible');
});
