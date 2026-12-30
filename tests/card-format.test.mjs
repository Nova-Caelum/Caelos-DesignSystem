import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkFormat } from '../atelier-engine/card-format/index.mjs';
import { RULES } from '../atelier-engine/card-format/rules.mjs';
import { loadCatalog } from '../atelier-engine/lib/recipe.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const catalog = loadCatalog(path.join(repo, 'token_catalog'));
const folder = path.join(mkdtempSync(path.join(tmpdir(), 'card-format-')), 'recipes');
// The real path: a copy of a link would let a test write into the real folder.
cpSync(realpathSync(path.join(repo, 'recipes')), folder, { recursive: true });

// A card with no fault. Each test below changes one thing of it.
const FILE = 'controls.shared.sample.yaml';
const GOOD = `id: controls.shared.sample
isVariantOf: none
description: A card for the tests.
tier: 2
platform: shared
lifecycle: draft

slots:
  label:   { part: label, accepts: [text], min: 1, max: 1 }
  description: { part: description, accepts: [free-content] }

props:
  disabled: { type: boolean, default: false }
  size:     { enum: [md, lg], default: lg }

examples:
  default: { label: Allow, size: md }

fixed:
  anatomy:
    root:
      contains: [icon, label, description, allow, tag]
      display: flex
    icon:
      component: primitives.shared.icon
      props: { glyph: KeyRound }
    label: {}
    description: {}
    allow:
      component: controls.shared.button
      slots: { label: Allow }
      props: { variant: primary }
    tag:
      textContent: "{aria-posinset} of {aria-setsize}"
      font-size: "{host.text-size}"
  states:
    default:  { layerStyle: primitives.shared.layerStyles.ink-rest }
    hover:    { layerStyle: primitives.shared.layerStyles.ink-rest }
    focus:    { layerStyle: primitives.shared.layerStyles.ink-rest }
    pressed:  { layerStyle: primitives.shared.layerStyles.ink-rest }
    disabled: { layerStyle: primitives.shared.layerStyles.ink-disabled }
    precedence: [disabled, pressed, hover, focus, default]
  rules:
    - { id: medium, when: { size: md }, root: { display: block } }
    - { id: down, when: { state: pressed }, root: { display: flex } }
  behavior:
    root: It does one thing.
  accessibility: { role: button, aria-label: label }
  needs-from-host:
    text-size: "{base.type.size.px-14}"
`;

function findings(text, options) {
  writeFileSync(path.join(folder, FILE), text);
  return checkFormat(folder, { catalog, ...options }).filter((finding) => finding.file === FILE);
}
// The line of the first line of `text` that holds `mark`.
const lineOf = (text, mark) => {
  const index = text.split('\n').findIndex((line) => line.includes(mark));
  assert.notEqual(index, -1, `no line holds ${mark}`);
  return index + 1;
};
const change = (text, from, to) => {
  assert.ok(text.includes(from), `the good card does not hold ${from}`);
  return text.replace(from, () => to);
};

test('the good card gives no finding', () => assert.deepEqual(findings(GOOD), []));

// rule name: [text to replace, new text, a mark of the line that the finding is on (none: line 1)]
const BAD = {
  'card-line-missing': ['lifecycle: draft\n', '', null],
  'card-line-unknown': ['tier: 2', 'tier: 2\ncolour: red', 'colour: red'],
  'fixed-line-unknown': ['  behavior:', '  extra: 1\n  behavior:', 'extra: 1'],
  platform: ['platform: shared', 'platform: watch', 'platform: watch'],
  lifecycle: ['lifecycle: draft', 'lifecycle: done', 'lifecycle: done'],
  'family-is-itself': ['isVariantOf: none', 'isVariantOf: controls.shared.sample', 'isVariantOf'],
  'family-unknown': ['isVariantOf: none', 'isVariantOf: controls.shared.nothing', 'isVariantOf'],
  'wrong-kind': ['description: A card for the tests.', 'description: [a, b]', 'description:'],
  'empty-value': ['description: A card for the tests.', 'description: "   "', 'description:'],
  'undecided-outside-motion': ['default: lg }', 'default: undecided }', 'default: undecided'],
  'slot-part-unknown': ['part: description,', 'part: nowhere,', 'part: nowhere'],
  'slot-line-unknown': ['min: 1, max: 1 }', 'min: 1, most: 1 }', 'most: 1'],
  'slot-accepts': ['accepts: [text]', 'accepts: [label]', 'accepts: [label]'],
  'free-content-alone': ['accepts: [free-content]', 'accepts: [free-content, text]', 'free-content, text'],
  'free-content-own-part': ['part: description,', 'part: icon,', 'part: icon, accepts: [free'],
  'name-unknown': ['  disabled: { type', '  zzz: { type: string }\n  disabled: { type', 'zzz:'],
  'prop-line-unknown': ['default: lg }', 'initial: lg }', 'initial: lg'],
  'default-not-in-enum': ['default: lg }', 'default: xl }', 'default: xl'],
  'default-not-boolean': ['default: false }', 'default: no }', 'default: no }'],
  'when-value': ['when: { size: md }', 'when: { size: xl }', 'size: xl'],
  'set-on-card-inside': ['      props: { variant: primary }', '      props: { variant: primary }\n      color: red', 'color: red'],
  'card-cannot-count': ['of {aria-setsize}', 'of {total}', '{total}'],
  'part-when-not-prop': ['    description: {}', '    description: { when: { open: true } }', 'open: true'],
  'not-a-css-name': ['      display: flex', '      shine: flex', 'shine: flex'],
  'look-unknown': ['hover:    { layerStyle: primitives.shared.layerStyles.ink-rest }', 'hover:    { layerStyle: primitives.shared.layerStyles.none-such }', 'none-such'],
  'free-content-word': ['label: Allow, size: md', 'label: Allow, description: [{ a: b }], size: md', 'description: [{ a: b }]'],
  'prop-unknown': ['{ variant: primary }', '{ flavour: primary }', 'flavour'],
  'prop-value-not-in-enum': ['{ variant: primary }', '{ variant: loud }', 'variant: loud'],
  'prop-value-not-boolean': ['{ variant: primary }', '{ danger: maybe }', 'danger: maybe'],
  'glyph-unknown': ['{ glyph: KeyRound }', '{ glyph: NoSuchIcon }', 'NoSuchIcon'],
  'slot-unknown': ['slots: { label: Allow }', 'slots: { label: Allow, title: Allow }', 'title: Allow'],
  'hidden-label-needs-other': ['{ variant: primary }', '{ isLabelHidden: true }', 'isLabelHidden: true'],
  'slot-needs-content': ['      slots: { label: Allow }\n', '', '    allow:'],
  'prop-required': ['      props: { glyph: KeyRound }\n', '', '    icon:'],
  'part-empty': ['    description: {}', '    description:', '    description:'],
  'part-name-unknown': ['    description: {}', '    description: {}\n    zzz: {}', 'zzz: {}'],
  'contains-unknown-part': ['allow, tag]', 'allow, tag, ghost]', 'ghost'],
  'component-unknown': ['component: controls.shared.button', 'component: controls.shared.nothing', 'controls.shared.nothing'],
  'parts-tree': ['allow, tag]', 'allow]', '    tag:'],
  'states-row-unknown': ['  states:\n', '  states:\n    zzz:\n', 'zzz:'],
  'state-missing': ['    pressed:  { layerStyle: primitives.shared.layerStyles.ink-rest }\n', '', 'states:'],
  'state-unknown': ['    precedence:', '    success: { layerStyle: primitives.shared.layerStyles.ink-rest }\n    precedence:', 'success: {'],
  precedence: ['[disabled, pressed, hover, focus, default]', '[disabled, pressed, hover, focus]', 'precedence:'],
  'rule-id-twice': ['id: down,', 'id: medium,', 'state: pressed'],
  'rule-when-unknown': ['when: { state: pressed }', 'when: { mood: pressed }', 'mood: pressed'],
  'rule-part-unknown': ['root: { display: block }', 'ghost: { display: block }', 'ghost:'],
  'rule-state-unknown': ['state: pressed }', 'state: success }', 'state: success'],
  'behavior-name': ['    root: It does one thing.', '    zzz: It does one thing.', 'zzz: It does'],
  'accessibility-part': ['aria-label: label }', 'aria-label: label, ghost: { role: button } }', 'ghost'],
  'aria-role': ['role: button', 'role: knob', 'role: knob'],
  'aria-name': ['aria-label: label', 'aria-shine: label', 'aria-shine'],
  'host-not-listed': ['    text-size: "{base', '    other: "{base', '"{host.text-size}"'],
  'examples-not-a-map': ['examples:\n  default: { label: Allow, size: md }', 'examples: [one]', 'examples:'],
  'example-prop-required': ['default: false }', 'default: false, required: true }', '  default: { label'],
  'example-value-not-in-enum': ['label: Allow, size: md', 'label: Allow, size: xl', 'size: xl'],
  'example-value-not-boolean': ['label: Allow, size: md', 'label: Allow, disabled: perhaps', 'perhaps'],
  'example-not-named': ['default: { label: Allow, size: md }', 'default: Allow', 'default: Allow'],
  'example-name-unknown': ['label: Allow, size: md', 'label: Allow, mood: md', 'mood: md'],
  'example-slot-missing': ['label: Allow, size: md', 'size: md', 'default: { size'],
  'example-slot-count': ['label: Allow, size: md', 'label: [One, Two]', '[One, Two]'],
  'example-item-needs': ['accepts: [free-content] }', 'accepts: [component:controls.shared.button-menu-row] }', null],
  'not-readable': ['tier: 2', 'tier: 2\ntier: 3', 'tier: 3'],
};
// Cases that need a second change, or a line that is not a mark in the text.
const ALSO = {
  // The looks become rows: the good ones move under a name that no prop has.
  'states-row-unknown': (text) => {
    const changed = text.replace(/( {4}zzz:\n)((?: {4}\w+:.*\n)+)/, (whole, head, looks) => head + looks.replace(/^/gm, '  ').replace(/ +$/, ''));
    return { text: changed, line: lineOf(changed, 'zzz:') };
  },
  'example-item-needs': (text) => {
    const changed = change(text, 'label: Allow, size: md', 'label: Allow, description: [Pencil]');
    return { text: changed, line: lineOf(changed, 'description: [Pencil]') };
  },
};

for (const [rule, [from, to, mark]] of Object.entries(BAD)) {
  test(`${rule}: the fault is named on its line`, () => {
    let text = change(GOOD, from, to);
    let line = mark === null ? 1 : lineOf(text, mark);
    if (ALSO[rule]) ({ text, line } = ALSO[rule](text));
    const found = findings(text).filter((finding) => finding.rule === rule);
    assert.ok(found.length, `no finding of ${rule}`);
    assert.ok(found.some((finding) => finding.line === line), `expected line ${line}, got ${found.map((finding) => finding.line)}`);
    for (const finding of found) assert.ok(finding.what && finding.fix && finding.file === FILE);
  });
}

test('each rule name of the unit has a bad card', () => {
  const source = readFileSync(path.join(repo, 'atelier-engine/card-format/card.mjs'), 'utf8')
    + readFileSync(path.join(repo, 'atelier-engine/card-format/kinds.mjs'), 'utf8')
    + readFileSync(path.join(repo, 'atelier-engine/card-format/index.mjs'), 'utf8');
  const named = [...source.matchAll(/(?:report\(|rule: |oneOf\('\w+', (?:PLATFORMS|\[[^\]]*\]), )'([a-z][a-z-]+)'/g)].map((match) => match[1]);
  assert.deepEqual(named.filter((rule) => !Object.hasOwn(BAD, rule)), []);
});

test('each rule name points to words of the README', () => {
  const readme = readFileSync(path.join(repo, 'recipes/README.md'), 'utf8');
  assert.deepEqual([...RULES.keys()].sort(), Object.keys(BAD).sort());
  assert.deepEqual([...RULES.values()].filter((words) => words !== null && !readme.includes(words)), []);
});

test('a thing that fills a card inside an example gives what that card takes', () => {
  const menu = change(GOOD, 'accepts: [free-content] }', 'accepts: [component:controls.shared.button-menu-row] }');
  const row = (given) => change(menu, 'label: Allow, size: md', `label: Allow, description: [${given}]`);
  assert.deepEqual(findings(row('{ icon: Pencil, label: Rename, confirm: true }')), []);
  assert.deepEqual(findings(row('{ icon: NoSuch, label: Rename, zzz: 1, confirm: perhaps }')).map(({ rule }) => rule).sort(),
    ['example-name-unknown', 'example-value-not-boolean', 'glyph-unknown']);
});

test('five faults give five findings', () => {
  let text = change(GOOD, 'platform: shared', 'platform: watch');
  text = change(text, 'default: lg }', 'default: xl }');
  text = change(text, '      display: flex', '      shine: flex');
  text = change(text, 'role: button', 'role: knob');
  text = change(text, '    root: It does one thing.', '    zzz: It does one thing.');
  assert.deepEqual(findings(text).map(({ rule, line }) => [rule, line]).sort(), [
    ['aria-role', lineOf(text, 'role: knob')], ['behavior-name', lineOf(text, 'zzz: It does')],
    ['default-not-in-enum', lineOf(text, 'default: xl')], ['not-a-css-name', lineOf(text, 'shine: flex')],
    ['platform', lineOf(text, 'platform: watch')],
  ]);
});

test('a draft can leave a value open', () => {
  const text = change(GOOD, 'default: lg }', 'default: undecided }');
  assert.deepEqual(findings(text).map(({ rule }) => rule).sort(), ['default-not-in-enum', 'undecided-outside-motion']);
  assert.deepEqual(findings(text, { draft: true }), []);
});

test('odd names and odd kinds give findings, not errors', () => {
  for (const word of ['__proto__', 'constructor', 'toString']) {
    assert.ok(findings(change(GOOD, 'part: label,', `part: ${word},`)).length, word);
    assert.ok(findings(change(GOOD, 'aria-label: label }', `aria-label: label, ${word}: { role: button } }`)).length, word);
    assert.ok(findings(change(GOOD, '    description: {}', `    ${word}: {}`)).length, word);
  }
  for (const odd of ['zzz', '7', '[zzz]', '{ zzz: zzz }', '']) {
    assert.ok(findings(change(GOOD, '    root: It does one thing.\n  accessibility: { role: button, aria-label: label }', `    root: It does one thing.\n  accessibility: ${odd}`)).length, odd);
  }
});

test('the 8 real cards give no finding', () => {
  writeFileSync(path.join(folder, FILE), GOOD);
  assert.deepEqual(checkFormat(path.join(repo, 'recipes'), { catalog }), []);
});

test('the unit imports nothing from scripts/', () => {
  const unit = path.join(repo, 'atelier-engine/card-format');
  const imports = readdirSync(unit).flatMap((file) => [...readFileSync(path.join(unit, file), 'utf8').matchAll(/(?:from|import\()\s*'([^']+)'/g)].map((match) => match[1]));
  assert.ok(imports.length);
  assert.deepEqual(imports.filter((name) => name.includes('scripts')), []);
});

test('parts that hold each other in a ring are refused', () => {
  const text = change(change(GOOD, 'allow, tag]', 'allow]'), '    description: {}', '    description: {}\n    extra: { contains: [tag] }');
  const ring = change(text, '      font-size: "{host.text-size}"', '      font-size: "{host.text-size}"\n      contains: [extra]');
  assert.deepEqual(findings(ring).filter((finding) => finding.rule === 'parts-tree').map(({ line }) => line).sort(),
    [lineOf(ring, 'extra: {'), lineOf(ring, '    tag:')].sort());
});
