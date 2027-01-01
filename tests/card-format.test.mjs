import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ALLOWED_ROWS } from '../atelier-engine/card-format/folder.mjs';
import { checkFormat, visible } from '../atelier-engine/card-format/index.mjs';
import { RULES } from '../atelier-engine/card-format/rules.mjs';
import { SHAPE_LINES } from '../atelier-engine/card-format/shapes.mjs';
import { FUNCTION_PARTS } from '../atelier-engine/card-format/values.mjs';
import { loadCatalog } from '../atelier-engine/lib/recipe.mjs';
import { DEFAULTS, LISTS, LOOKS_FILE } from '../atelier-engine/lib/recipe-data.mjs';

// createRequire, not import: the commit hook runs a snapshot that finds packages through NODE_PATH.
const { isMap, isSeq, parseDocument } = createRequire(import.meta.url)('yaml');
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
  'slot-count-not-whole': ['min: 1, max: 1 }', 'min: one, max: 1 }', 'min: one'],
  'slot-max-below-min': ['min: 1, max: 1 }', 'min: 2, max: 1 }', 'min: 2'],
  'prop-type': ['{ enum: [md, lg], default: lg }', '{ enum: [md, lg], type: text, default: lg }', 'type: text'],
  'prop-required-not-boolean': ['default: false }', 'default: false, required: yes }', 'required: yes'],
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

// ---------------------------------------------------------------- the folder

// A copy of the real folder with one thing changed. Its token catalog is the real one.
function damaged(changes) {
  const copy = path.join(mkdtempSync(path.join(tmpdir(), 'card-format-')), 'recipes');
  cpSync(realpathSync(path.join(repo, 'recipes')), copy, { recursive: true });
  for (const [file, how] of Object.entries(changes)) {
    const at = path.join(copy, file);
    if (how === null) unlinkSync(at);
    else if (how === 'folder') mkdirSync(at);
    else if (how === 'symlink') symlinkSync(path.join(copy, 'words.yaml'), at);
    else if (typeof how === 'string') writeFileSync(at, how);
    else writeFileSync(at, how.reduce((text, [from, to]) => change(text, from, to), readFileSync(at, 'utf8')));
  }
  return { findings: checkFormat(copy, { catalog }), text: (file) => readFileSync(path.join(copy, file), 'utf8') };
}
const rows = (findings) => findings.map(({ rule, file, line }) => [rule, file, line]);

const INPUT = 'controls.shared.input.yaml';
const CLOUD = 'controls.shared.input.cloud.yaml';
const ICON = 'primitives.shared.icon.yaml';
const PIECE = `id: controls.shared.extra
description: A piece for the tests.
tier: 2
styles:
  opacity: "{base.opacity.full}"
`;
// rule name: [the changes, the file of the finding, a mark of its line (null: line 1)]
const FOLDER_BAD = {
  'list-name-unknown': [{ 'allowed.yaml': [['families:\n', 'familys:\n']] }, 'allowed.yaml', 'familys:'],
  'word-missing': [{ 'words.yaml': [['  slots: {', '  slotz: {']] }, 'words.yaml', 'words:'],
  'not-a-file': [{ extra: 'folder' }, 'extra', null],
  'file-type': [{ 'note.md': 'x\n' }, 'note.md', null],
  'file-kind': [{ 'zzz.yaml': 'name: 1\n' }, 'zzz.yaml', null],
  'fixed-and-styles': [{ [ICON]: [['\nfixed:', '\nstyles: {}\nfixed:']] }, ICON, 'styles: {}'],
  'file-missing': [{ 'words.yaml': null }, 'words.yaml', null],
  'list-layout': [{ 'words.yaml': 'words:\n  id: { where: top, source: x, status: standard }\n' }, 'words.yaml', null],
  'list-heading-missing': [{ 'css-properties.yaml': [['properties:', 'names:']] }, 'css-properties.yaml', null],
  'list-entry': [{ 'css-properties.yaml': [['  - accent-color', '  - [accent-color]']] }, 'css-properties.yaml', '[accent-color]'],
  'word-entry': [{ 'words.yaml': [['id: { where: "top", source: "Tokens Studio; Adobe", status: "standard" }', 'id: standard']] }, 'words.yaml', 'id: standard'],
  'allowed-entry': [{ 'allowed.yaml': [['reason: agreed with Daniel to move down to the Button', 'reason: ""']] }, 'allowed.yaml', '- card: controls.shared.button'],
  'value-unused': [{ 'allowed.yaml': [['families:\n', 'families:\n  base.size: {}\n']] }, 'allowed.yaml', 'base.size: {}'],
  'id-not-a-name': [{ [ICON]: [['id: primitives.shared.icon', 'id: 7']] }, ICON, 'id: 7'],
  'file-name': [{ [ICON]: [['id: primitives.shared.icon', 'id: primitives.shared.other']] }, ICON, 'id: primitives.shared.other'],
  'id-twice': [{ 'zzz.yaml': PIECE.replace('controls.shared.extra', 'primitives.shared.icon').replace('tier: 2', 'tier: 1') }, 'zzz.yaml', 'id:'],
  'tier-number': [{ [ICON]: [['tier: 1', 'tier: 9']] }, ICON, 'tier: 9'],
  'tier-word': [{ [ICON]: [['tier: 1', 'tier: 2']] }, ICON, 'tier: 2'],
  'piece-line-unknown': [{ 'zzz.yaml': `${PIECE}colour: red\n` }, 'zzz.yaml', 'colour: red'],
  'piece-line-missing': [{ 'zzz.yaml': PIECE.replace('description: A piece for the tests.\n', '') }, 'zzz.yaml', null],
  'look-no-color': [{ 'layerStyles.yaml': [["  color: '{primitives.shared.typography.tone.default}'\n", '']] }, 'layerStyles.yaml', 'cloud-rest:'],
  'defaults-rule-when': [{ 'defaults.yaml': [['platform: mobile }', 'platform: watch }']] }, 'defaults.yaml', 'phone-text'],
  'defaults-rule-line': [{ 'defaults.yaml': [['text: { font-size:', 'text: { zzz: 1, font-size:']] }, 'defaults.yaml', 'phone-text'],
  'pieces-entry-missing': [{ 'zzz.yaml': PIECE }, 'zzz.yaml', null],
  'pieces-line-gone': [{ 'pieces.yaml': [['    - "styles > isolation"\n', '    - "styles > isolation"\n    - "styles > zoom"\n']] }, CLOUD, 'styles:'],
  'pieces-line-new': [{ 'pieces.yaml': [['    - "styles > isolation"\n', '']] }, CLOUD, 'isolation:'],
  'shapes-ceiling': [{ 'shapes.yaml': [['ceiling: 30', 'ceiling: many']] }, 'shapes.yaml', 'ceiling: many'],
  'shapes-over-ceiling': [{ 'shapes.yaml': [['ceiling: 30', 'ceiling: 2']] }, 'shapes.yaml', 'ceiling: 2'],
  'shape-line-missing': [{ 'shapes.yaml': [['    made-for: a colour at a strength, on nothing\n', '']] }, 'shapes.yaml', '  tint:'],
  'shape-no-fields': [{ 'shapes.yaml': [['fields: [color, background-color,', 'field: [color, background-color,']] }, 'shapes.yaml', '  tint:'],
  'shape-field-not-css': [{ 'shapes.yaml': [['fields: [color, background-color,', 'fields: [zzz, color, background-color,']] }, 'shapes.yaml', 'fields: [zzz'],
  'shape-var': [{ 'shapes.yaml': [['{strength}, transparent)"', '{strength}, var(--x))"']] }, 'shapes.yaml', 'var(--x)'],
  'shape-slot-without-kind': [{ 'shapes.yaml': [['slots: { colour: [base.color], strength: [base.opacity] }', 'slots: { colour: [base.color], strength: [] }']] }, 'shapes.yaml', 'strength: []'],
  'shape-slot-not-in-text': [{ 'shapes.yaml': [['strength: [base.opacity] }', 'strength: [base.opacity], extra: [base.color] }']] }, 'shapes.yaml', 'extra: [base.color]'],
  'shape-slot-kind-unknown': [{ 'shapes.yaml': [['slots: { colour: [base.color], strength', 'slots: { colour: [base.zzz], strength']] }, 'shapes.yaml', '[base.zzz]'],
  'shape-no-slot': [{ 'shapes.yaml': [['shapes:\n', 'shapes:\n  zzz:\n    made-for: x\n    text: "none"\n    slots: {}\n    fields: [color]\n']] }, 'shapes.yaml', 'text: "none"'],
  'shape-typed-value': [{ 'shapes.yaml': [['{strength}, transparent)"', '{strength}, red)"']] }, 'shapes.yaml', ', red)'],
  'shape-twice': [{ 'shapes.yaml': [['text: "color-mix(in srgb, {colour} {strength}, {onto})"', 'text: "color-mix(in srgb, {colour} {strength}, transparent)"   # twice']] }, 'shapes.yaml', '# twice'],
  'shape-unused': [{ 'shapes.yaml': [['shapes:\n', 'shapes:\n  zzz:\n    made-for: x\n    text: "brightness({blur})"\n    slots: { blur: [base.blur] }\n    fields: [filter]\n']] }, 'shapes.yaml', '  zzz:'],
  'shape-unknown': [{ 'glass.yaml': [['shape: tint', 'shape: tone']] }, 'glass.yaml', 'shape: tone'],
  'shape-field-refused': [{ 'glass.yaml': [['  backdrop-filter:\n    shape: glass-blur', '  width:\n    shape: glass-blur']] }, 'glass.yaml', '  width:'],
  'shape-slot-missing': [{ 'glass.yaml': [['    strength: "{primitives.shared.glass.base-alpha}"\n', '']] }, 'glass.yaml', 'background-color:'],
  'shape-slot-not-link': [{ 'glass.yaml': [['"{primitives.shared.glass.base-alpha}"', 'undecided']] }, 'glass.yaml', 'strength: undecided'],
  'shape-slot-kind': [{ 'glass.yaml': [['"{primitives.shared.glass.base-alpha}"', '"{primitives.shared.glass.body}"']] }, 'glass.yaml', 'strength: "{primitives.shared.glass.body}"'],
  'shape-slot-unknown': [{ 'glass.yaml': [['    strength: "{primitives.shared.glass.base-alpha}"\n', '    strength: "{primitives.shared.glass.base-alpha}"\n    extra: 1\n']] }, 'glass.yaml', 'extra: 1'],
  'needs-calc': [{ [ICON]: [['      flex-shrink: 0\n', '      flex-shrink: 0\n      top: "{base.space.px-8} * 2"\n']] }, ICON, 'px-8} * 2'],
  'stroke-width': [{ [ICON]: [['stroke-width:   #', 'stroke-width: "{base.space.px-8}"   #'], ['        shape: share-of-box\n        share: "{base.ratio.fraction-1-of-12}"\n', '']] }, ICON, 'stroke-width: "{base'],
  scope: [{ 'glass.yaml': [['  backdrop-filter:\n', '  font-size: "{base.space.px-8}"\n  backdrop-filter:\n']] }, 'glass.yaml', 'font-size:'],
  'link-broken': [{ [INPUT]: [['{controls.shared.input.radius}', '{controls.shared.input.radios}']] }, INPUT, 'input.radios'],
  'link-braces': [{ 'glass.yaml': [['  backdrop-filter:\n', '  color: "{base.space"\n  backdrop-filter:\n']] }, 'glass.yaml', 'color: "{base.space"'],
  'link-up-tier': [{ 'glass.yaml': [['  backdrop-filter:\n', '  width: "{overlays.shared.alert.hint-size}"\n  backdrop-filter:\n']] }, 'glass.yaml', 'alert.hint-size'],
  'card-up-tier': [{ [ICON]: [['    root:\n', '    root:\n      component: controls.shared.button\n']] }, ICON, 'component: controls.shared.button'],
  'token-catalog': null,
};

for (const [rule, row] of Object.entries(FOLDER_BAD)) {
  if (!row) continue;
  const [changes, file, mark] = row;
  test(`${rule}: the fault is named in its file and on its line`, () => {
    const { findings, text } = damaged(changes);
    // A file that is not there is the one finding with no line.
    const line = rule === 'file-missing' ? null : mark === null ? 1 : lineOf(text(file), mark);
    assert.ok(findings.some((finding) => finding.rule === rule && finding.file === file && finding.line === line),
      `expected ${file}:${line}, got ${JSON.stringify(rows(findings).slice(0, 8))}`);
    for (const finding of findings) assert.ok(finding.what && finding.fix && (finding.line || finding.rule === 'file-missing'));
  });
}

test('token-catalog: a broken token catalog is named', () => {
  const found = checkFormat(path.join(repo, 'recipes'), { catalog: { ...catalog, problems: ['broken'] } });
  assert.deepEqual(rows(found), [['token-catalog', 'token_catalog', 1]]);
});

test('a symlink is refused', () => {
  assert.deepEqual(rows(damaged({ 'other.yaml': 'symlink' }).findings), [['not-a-file', 'other.yaml', 1]]);
});

// ---------------------------------------------------------------- one fault gives one finding

const BUTTON = 'controls.shared.button.yaml';
// Each container of the Button card, with a list in its place. Two other cards hold the Button and give it values;
// they add no finding.
for (const [name, from] of [['anatomy', '\n  anatomy:'], ['slots', '\nslots:'], ['props', '\nprops:'], ['states', '\n  states:']]) {
  test(`a list in the place of ${name} on the Button card gives one finding`, () => {
    const copy = damaged({});
    const lines = copy.text(BUTTON).split('\n');
    const start = lines.findIndex((line) => line.startsWith(from.slice(1)));
    assert.ok(start >= 0, `no line ${from}`);
    const indent = from.slice(1).search(/\S/);
    let end = start + 1;
    while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > indent)) end += 1;
    lines.splice(start, end - start, `${lines[start].replace(/ *#.*$/, '')} [one]`, '');
    assert.deepEqual(rows(damaged({ [BUTTON]: lines.join('\n') }).findings), [['wrong-kind', BUTTON, start + 1]]);
  });
}

test('no anatomy on the Button card gives one finding', () => {
  const lines = damaged({}).text(BUTTON).split('\n');
  const start = lines.indexOf('  anatomy:');
  let end = start + 1;
  while (!lines[end].trim() || lines[end].search(/\S/) > 2) end += 1;
  lines.splice(start, end - start);
  const found = damaged({ [BUTTON]: lines.join('\n') }).findings;
  assert.equal(found.length, 1, JSON.stringify(rows(found)));
});

test('a card that cannot be read, held by two other cards, gives one finding for each link to it', () => {
  const card = 'controls.shared.button.yaml';
  const holder = 'overlays.shared.alert-question.yaml';
  const other = 'overlays.shared.alert-permission.yaml';
  const { findings, text } = damaged({ [card]: 'a: [\n' });
  const links = [holder, other].flatMap((file) => text(file).split('\n')
    .flatMap((line, index) => (/component: ?controls\.shared\.button($|[\] ,}])/.test(line) ? [[file, index + 1]] : [])));
  assert.equal(new Set(links.map(([file]) => file)).size, 2);
  assert.equal(findings.filter((finding) => finding.file === card).length, 1);
  assert.deepEqual(findings.filter((finding) => finding.file !== card).map(({ rule, file, line }) => `${rule} ${file}:${line}`).sort(),
    links.map(([file, line]) => `component-unknown ${file}:${line}`).sort());
  for (const finding of findings.filter((one) => one.file !== card)) assert.match(finding.what, /cannot be read/);
});

test('a link to a card says why: misspelled, not there, not a card', () => {
  const change1 = (to) => damaged({ [ICON]: null, 'overlays.shared.alert.yaml': [], ...to }).findings.filter((finding) => finding.rule === 'component-unknown');
  assert.match(change1({})[0].what, /no card has that name|that card is not there/);
  assert.match(change1({ [ICON]: 'name: 1\n' })[0].what, /not a card/);
});

test('a line of a look in a state of a card takes CSS names', () => {
  const text = change(GOOD, 'pressed:  { layerStyle', 'pressed:  { zzz: 1, layerStyle');
  assert.deepEqual(findings(text).map(({ rule, line }) => [rule, line]), [['not-a-css-name', lineOf(text, 'zzz: 1')]]);
});

test('a wrong name gets the likely one', () => {
  assert.match(findings(change(GOOD, 'component: controls.shared.button', 'component: controls.shared.buton'))[0].what, /Did you mean controls\.shared\.button/);
  assert.match(findings(change(GOOD, 'platform: shared', 'platform: shred'))[0].fix, /Did you mean shared/);
});

test('each file of a wrong tier, a lost shape line and a broken list is named alone', () => {
  assert.deepEqual(rows(damaged({ [ICON]: [['tier: 1', 'tier: 2']] }).findings).map(([rule, file]) => [rule, file]), [['tier-word', ICON]]);
  assert.deepEqual(rows(damaged({ 'shapes.yaml': [['    made-for: a colour at a strength, on nothing\n', '']] }).findings).map(([rule, file]) => [rule, file]),
    [['shape-line-missing', 'shapes.yaml']]);
  for (const file of ['shapes.yaml', 'words.yaml', 'scopes.yaml', 'allowed.yaml', 'pieces.yaml', 'css-properties.yaml', 'aria-names.yaml', 'layerStyles.yaml']) {
    assert.deepEqual(rows(damaged({ [file]: 'a: [\n' }).findings), [['not-readable', file, 2]], file);
  }
});

test('the frozen folder of the reader test lacks two lists, the platform of each group and two words, and gives no other finding', () => {
  assert.deepEqual(rows(checkFormat(path.join(repo, 'tests/fixtures/recipes/frozen'), { catalog })),
    [...[3, 13, 20].map((line) => ['platform', 'defaults.yaml', line]), ['file-missing', 'field-words.yaml', null], ['file-missing', 'shapes.yaml', null], ['word-missing', 'words.yaml', 5], ['word-missing', 'words.yaml', 5]]);
});

test('findings come in order: by file, then by line', () => {
  const { findings } = damaged({ 'glass.yaml': [['  backdrop-filter:\n', '  zzz: 1\n  backdrop-filter:\n'], ['tier: 1', 'tier: 9']], [ICON]: [['tier: 1', 'tier: 9']] });
  const order = findings.map(({ file, line }) => [file, line]);
  assert.ok(order.length >= 3);
  assert.deepEqual(order, [...order].sort(([a, one], [b, two]) => (a === b ? one - two : a < b ? -1 : 1)));
});

test('a value in a wrong place gets the value with the nearest number', () => {
  const found = damaged({ 'glass.yaml': [['  backdrop-filter:\n', '  font-size: "{base.space.px-13}"\n  backdrop-filter:\n']] }).findings;
  assert.match(found.find((finding) => finding.rule === 'scope').fix, /(has the same number|The nearest number is)/);
});

test('a value of a component that is wrong in the catalog says what is wrong with it', () => {
  const own = (values, more) => {
    const changed = { ...catalog, values: new Map([...catalog.values, ...values.map(([name, v, t = 'dimension']) => [name, { t, v }])]) };
    return findings(change(GOOD, 'font-size: "{host.text-size}"', `font-size: "{${more}}"`), { catalog: changed }).filter((finding) => finding.rule === 'scope');
  };
  const [alone] = own([['controls.shared.own', { value: 13, unit: 'px' }]], 'controls.shared.own');
  assert.match(alone.what, /controls\.shared\.own has a value of its own and no foundation, and font-size takes the size of text/);
  assert.match(alone.fix, /base\.type\.size\.px-13 has the same number\./);
  const [kind] = own([['controls.shared.own', '{base.type.size.px-13}', 'number']], 'controls.shared.own');
  assert.match(kind.what, /controls\.shared\.own is a number in the catalog, and base\.type\.size\.px-13, which it stands for, is a dimension\./);
});

// [what is changed, the card, the one finding that it must give]
const ONE_OF_A_KIND = [
  ['a map in the place of platform', 'platform: shared', 'platform: { a: b }', 'wrong-kind'],
  ['an empty item in contains', 'allow, tag]', 'allow, tag, ""]', 'empty-value'],
  ['a map in the place of an accepted thing', 'accepts: [text]', 'accepts: [{ a: b }]', 'wrong-kind'],
  ['an empty part under accessibility', 'aria-label: label }', 'aria-label: label, zzz: }', 'empty-value'],
  ['a map in the place of a state of precedence', '[disabled, pressed, hover, focus, default]', '[disabled, pressed, hover, focus, { a: b }]', 'wrong-kind'],
  ['a map in the place of a value of an enum', 'enum: [md, lg]', 'enum: [md, lg, { a: b }]', 'wrong-kind'],
  // What is empty has one fault: it is empty. Its kind and its value are not judged.
  ...['[]', '""', '" "'].map((empty) => [`${empty} where a map belongs`, '  description: { part: description, accepts: [free-content] }', `  description: ${empty}`, 'empty-value']),
  ['[] where one value belongs', 'platform: shared', 'platform: []', 'empty-value'],
  ['"" where a list belongs', 'accepts: [text]', 'accepts: ""', 'empty-value'],
  ['an empty value inside a thing of the wrong kind', 'platform: shared', 'platform: [""]', 'wrong-kind'],
  ['an empty enum of a prop with a default', 'enum: [md, lg]', 'enum: []', 'empty-value'],
  ['an empty value in the enum of a prop', 'enum: [md, lg]', 'enum: [md, " "]', 'empty-value'],
  ['an empty value in precedence', 'hover, focus, default]', 'hover, focus, ""]', 'empty-value'],
];
for (const [name, from, to, rule] of ONE_OF_A_KIND) {
  test(`${name} gives one finding`, () => assert.deepEqual(findings(change(GOOD, from, to)).map((finding) => finding.rule), [rule]));
}

for (const empty of ['[]', '""', '" "', '']) {
  test(`an empty platform "${empty}" in a rule of the defaults gives one finding`, () => {
    const found = damaged({ 'defaults.yaml': [['platform: mobile }', `platform: ${empty} }`]] }).findings;
    assert.deepEqual(found.map((finding) => finding.rule), ['empty-value'], JSON.stringify(rows(found)));
  });
}

// The groups of the defaults are no closed list. One that is added follows the rules of the first three.
const ADDED = 'color: "{primitives.shared.typography.tone.default}"';
for (const [name, group, rule, expected, platform = 'shared'] of [
  ['changes a line of an added group', ADDED, `added: { ${ADDED} }`, []],
  ['changes a line that the added group does not have', ADDED, 'added: { gap: "{base.space.px-8}" }', ['defaults-rule-line']],
  ['changes a group that is not there', ADDED, `other: { ${ADDED} }`, ['defaults-rule-line']],
  ['changes the cursor, which is no CSS line', ADDED, 'behavior: { cursor: none }', ['defaults-rule-line']],
  ['changes what a state means', ADDED, 'states: { hover: none }', ['defaults-rule-line']],
  ['stands next to a look that is not there', 'layerStyle: primitives.shared.layerStyles.zzz', `text: { ${ADDED} }`, ['look-unknown']],
  // The group says which platform it is for.
  ['stands next to a group that does not say it', ADDED, `text: { ${ADDED} }`, ['platform'], null],
  ['changes a group for the phone', ADDED, `added: { ${ADDED} }`, [], 'mobile'],
  ['changes a group that is only for the desktop', ADDED, `added: { ${ADDED} }`, ['defaults-rule-line'], 'desktop'],
  ['changes the platform of a group', ADDED, 'added: { platform: mobile }', ['defaults-rule-line']],
  ...[['tablet', 'platform'], ['[mobile]', 'platform'], ['{ zzz: mobile }', 'platform'], ['""', 'empty-value'], ['undecided', 'undecided-outside-motion']]
    .map(([word, finding]) => [`stands next to a group for ${word}`, ADDED, `text: { ${ADDED} }`, [finding], word]),
]) {
  test(`a rule of the defaults that ${name}: ${expected.join() || 'no finding'}`, () => {
    const { findings: found } = damaged({
      'defaults.yaml': [['\nstates:', `\nadded:\n${platform ? `  platform: ${platform}\n` : ''}  ${group}\nstates:`], ['\nmotion:', `\n  - { id: zz, when: { platform: mobile }, ${rule} }\nmotion:`]],
      'pieces.yaml': [['  defaults:\n', `  defaults:\n    - "added > ${group.split(':')[0]}"\n${platform ? '    - "added > platform"\n' : ''}`]],
    });
    assert.deepEqual(found.map((finding) => finding.rule), expected, JSON.stringify(found));
  });
}

// The look of a state in the defaults has lines of its own.
for (const [name, rule, expected] of [
  ['a line that the look has', 'pressed: { height: "{base.size.px-44}" }', []],
  ['a line that the look does not have', 'hover: { height: "{base.size.px-44}" }', ['defaults-rule-line']],
  ['a line deeper than the look goes', 'pressed: { "::before": { height: "{base.size.px-44}" } }', ['defaults-rule-line']],
  ['a state that the group does not have', 'selected: { height: "{base.size.px-44}" }', ['defaults-rule-line']],
]) {
  test(`a rule of the defaults for the look of a state, ${name}: ${expected.join() || 'no finding'}`, () => {
    const { findings: found } = damaged({ 'defaults.yaml': [['\nmotion:', `\n  - { id: zz, when: { platform: mobile }, press-looks: { ${rule} } }\nmotion:`]] });
    assert.deepEqual(found.map((finding) => finding.rule), expected, JSON.stringify(found));
  });
}

// ---------------------------------------------------------------- a bad line in every kind of place

// Each kind of nested place in the cards, the pieces, the looks and the defaults, with one place of that kind. It is read
// from the files of today, so a new kind of place is found by itself. An item of a list is `*`, and so is a name when
// each name next to it is a map too, such as the parts of a card.
function places() {
  const kinds = new Map();
  for (const file of readdirSync(path.join(repo, 'recipes')).filter((name) => name.endsWith('.yaml') && (name === DEFAULTS || !LISTS.includes(name)))) {
    const text = readFileSync(path.join(repo, 'recipes', file), 'utf8');
    const document = parseDocument(text);
    const walk = (node, steps, kind) => {
      if (isSeq(node)) node.items.forEach((item, index) => walk(item, [...steps, index], `${kind} > *`));
      if (!isMap(node)) return;
      if (!kinds.has(kind)) kinds.set(kind, { file, text, steps });
      const alike = node.items.every(({ value }) => isMap(value));
      for (const { key, value } of node.items) walk(value, [...steps, key.value], `${kind} > ${alike ? '*' : key.value}`);
    };
    walk(document.contents, [], file === DEFAULTS ? 'defaults' : file === LOOKS_FILE ? 'looks' : document.has('fixed') ? 'card' : 'piece');
  }
  return kinds;
}

// The places where any name is right.
const ANY_NAME = {
  'card > fixed > needs-from-host': 'each name is a value that the app supplies, or a setting of the app under it',
  'card > fixed > behavior > keyboard': 'each name is a key, or the words for a few of them',
};

test('a line that does not belong is refused in every kind of place of the recipes', () => {
  const passed = [];
  const withLine = ({ file, text, steps }, [name, value]) => {
    const document = parseDocument(text);
    document.setIn([...steps, name], value);
    return damaged({ [file]: String(document) }).findings;
  };
  const kinds = places();
  // The value is a good one, so that the name is judged.
  for (const [kind, place] of kinds) if (!withLine(place, ['zzz-no-line', '{base.space.px-8}']).length) passed.push(kind);
  const free = Object.keys(ANY_NAME);
  assert.deepEqual(passed.filter((kind) => !free.some((name) => `${kind} > `.startsWith(`${name} > `))), []);
  assert.deepEqual(free.filter((name) => !passed.includes(name)), [], 'a place that is named here refuses a line now');

  // In a rule of the defaults, also a good CSS line that the defaults have somewhere else.
  const defaults = parseDocument(readFileSync(path.join(repo, 'recipes', DEFAULTS), 'utf8'));
  const good = defaults.contents.items.filter(({ value }) => isMap(value)).flatMap(({ value }) => value.items)
    .filter(({ value }) => String(value).startsWith('{')).map(({ key, value }) => [key.value, value.value]);
  const inRules = [...kinds].filter(([kind]) => kind.startsWith('defaults > rules > *'));
  assert.ok(inRules.length > 1);
  for (const [kind, place] of inRules) {
    const own = defaults.getIn(place.steps.slice(2));
    const line = good.find(([name]) => !(isMap(own) && own.has(name)));
    assert.deepEqual([kind, line, withLine(place, line).length > 0], [kind, line, true]);
  }
});

test('only a card and a group of the defaults say a platform: a part, a look and a piece do not', () => {
  for (const [file, from] of [[BUTTON_CARD, '    root:\n'], ['layerStyles.yaml', 'cloud-rest:\n'], [CLOUD_PIECE, 'styles:\n']]) {
    const indent = /^ */.exec(from)[0];
    const { findings: found } = damaged({ [file]: [[from, `${from}${indent}  platform: mobile\n`]] });
    assert.deepEqual(found.map((finding) => finding.rule), ['not-a-css-name'], `${file}: ${JSON.stringify(found)}`);
  }
});

test('a list with an entry that is no name is named alone', () => {
  for (const [file, from, to] of [['css-properties.yaml', '  - align-content', '  - 7'], ['pieces.yaml', '    - "styles > isolation"', '    - [a]']]) {
    assert.deepEqual(damaged({ [file]: [[from, to]] }).findings.map((finding) => [finding.rule, finding.file]), [['list-entry', file]]);
  }
});

test('a piece with a wrong id is still found under the name of its file', () => {
  const found = damaged({ [CLOUD]: [['id: controls.shared.input.cloud', 'id: controls.shared.input.zzz']] }).findings;
  assert.ok(!found.some((finding) => finding.rule === 'look-unknown'), JSON.stringify(rows(found)));
});

test('the slots that do not match the text of a shape give one finding', () => {
  const found = damaged({ 'shapes.yaml': [['slots: { colour: [base.color], strength: [base.opacity] }', 'slots: { zzz: [base.color] }']] }).findings;
  assert.deepEqual(found.map((finding) => finding.rule), ['shape-slot-without-kind', 'shape-slot-not-in-text']);
});

test('a value of a kind that the old check refused is still named', () => {
  const only = (changes) => damaged(changes).findings.map((finding) => [finding.rule, finding.file]);
  assert.deepEqual(only({ 'words.yaml': [['id: { where: "top"', 'id: { where: 7']] }), [['word-entry', 'words.yaml']]);
  assert.deepEqual(only({ [ICON]: [['enum: primitives.shared.icon.glossary', 'enum: 7']] }), [['wrong-kind', ICON]]);
  assert.deepEqual(only({ 'allowed.yaml': [['families:\n', 'families: zzz\nold:\n']] }).filter(([rule]) => rule === 'wrong-kind'), [['wrong-kind', 'allowed.yaml']]);
  assert.deepEqual(findings(change(GOOD, 'aria-label: label }', 'aria-label: label, root: { role: [button] } }')).map((finding) => finding.rule), ['aria-role']);
});

test('a "min" or a "required" that cannot be read is judged in its card only', () => {
  const slot = damaged({ [ICON]: [['required: true }', 'required: yes }']] }).findings;
  assert.deepEqual(slot.map((finding) => [finding.rule, finding.file]), [['prop-required-not-boolean', ICON]], JSON.stringify(rows(slot)));
});

test('a link that two slots of a shape give is named on both lines', () => {
  const twice = ['button.glow-offset}"', 'button.glow-offsex}"'];
  const broken = damaged({ 'layerStyles.yaml': [twice, twice] }).findings.filter((finding) => finding.rule === 'link-broken');
  assert.equal(new Set(broken.map((finding) => finding.line)).size, 2, JSON.stringify(rows(broken)));
});

test('a name in the place of the variants gives one finding on its line', () => {
  const found = damaged({ 'controls.shared.button.yaml': [['enum: [tonal, primary, text]', 'enum: zzz']] }).findings;
  assert.deepEqual(found.map((finding) => finding.rule), ['wrong-kind'], JSON.stringify(rows(found)));
});

for (const empty of ['[]', '""', '" "', '']) {
  test(`an empty list of variants "${empty}" on a card with rows of looks is named as empty`, () => {
    const found = damaged({ 'controls.shared.button.yaml': [['enum: [tonal, primary, text]', `enum: ${empty}`]] }).findings;
    assert.deepEqual(found.map((finding) => finding.rule), ['empty-value'], JSON.stringify(rows(found)));
  });
}

test('a slot that is left empty is one finding, also for the card that holds its card', () => {
  const found = damaged({ 'controls.shared.button-answer.yaml': [[/^  label:.*$/m.exec(readFileSync(path.join(repo, 'recipes/controls.shared.button-answer.yaml'), 'utf8'))[0], '  label:']] }).findings;
  assert.deepEqual(found.map((finding) => [finding.file, finding.rule]), [['controls.shared.button-answer.yaml', 'empty-value']], JSON.stringify(rows(found)));
});

test('a slot that accepts nothing is not judged as an icon in the card that holds its card', () => {
  const found = damaged({ 'controls.shared.button-menu-row.yaml': [['label: { part: label, accepts: [text],', 'label: { part: label, accepts: [],']] }).findings;
  assert.ok(found.every((finding) => finding.file === 'controls.shared.button-menu-row.yaml'), JSON.stringify(rows(found)));
});

test('field-words.yaml says which fields can be left open', () => {
  const open = [BUTTON_CARD, [['      display: inline-flex', '      display: inline-flex\n      transition: undecided']]];
  const rules = (...changes) => damaged(Object.fromEntries(changes)).findings.map((finding) => finding.rule);
  assert.deepEqual(rules(open), []);
  assert.deepEqual(rules(open, [FIELD_LIST, [['  transition: [undecided]', '  transition: [none]']]]), ['undecided-outside-motion']);
  const gap = [BUTTON_CARD, [['      gap: "{base.space.px-8}"', '      gap: undecided']]];
  assert.deepEqual(rules(gap), ['undecided-outside-motion']);
  assert.deepEqual(rules(gap, [FIELD_LIST, [['  transition: [undecided]', '  gap: [undecided]\n  transition: [undecided]']]]), []);
});

test('a number in the place of the variants gives one finding', () => {
  const found = damaged({ 'controls.shared.button.yaml': [['enum: [tonal, primary, text]', 'enum: 7']] }).findings;
  assert.deepEqual(found.map((finding) => finding.rule), ['wrong-kind'], JSON.stringify(rows(found)));
});

// What is damaged, and the findings as [rule, file] that it must give. `at(file, line, to)` rewrites one line.
const at = (file, line, to) => ({ [file]: [[line.exec(readFileSync(path.join(repo, 'recipes', file), 'utf8'))[0], to]] });
const [CLOUD_PIECE, BUTTON_CARD, FIELD_LIST] = ['controls.shared.input.cloud.yaml', 'controls.shared.button.yaml', 'field-words.yaml'];
const ONE_FINDING = [
  ['a list as the description of a piece', at(CLOUD_PIECE, /^description:.*$/m, 'description: [zzz]'), 'wrong-kind', CLOUD_PIECE],
  ['a list in a CSS field of a piece', at(CLOUD_PIECE, /^  position:.*$/m, '  position: [zzz]'), 'wrong-kind', CLOUD_PIECE],
  ['a list in a CSS field of a look', at('layerStyles.yaml', /^  color:.*$/m, '  color: [zzz]'), 'wrong-kind', 'layerStyles.yaml'],
  ['a list in a CSS field of the defaults', at('defaults.yaml', /^  padding:.*$/m, '  padding: [zzz]'), 'wrong-kind', 'defaults.yaml'],
  ['a word as motion', at('defaults.yaml', /^motion:.*$/m, 'motion: zzz'), 'wrong-kind', 'defaults.yaml'],
  ['a number as motion', at('defaults.yaml', /^motion:.*$/m, 'motion: 7'), 'wrong-kind', 'defaults.yaml'],
  ['a list as motion', at('defaults.yaml', /^motion:.*$/m, 'motion: [zzz]'), 'wrong-kind', 'defaults.yaml'],
  // What a field takes is no question when the field is no CSS name, or no line of the defaults.
  ['a typing mistake in a CSS name of a card', { [BUTTON_CARD]: [['      gap: "{', '      gapp: "{']] }, 'not-a-css-name', BUTTON_CARD],
  ['a typing mistake in a CSS name with a shape', { [BUTTON_CARD]: [['      padding:\n', '      paddin:\n']] }, 'not-a-css-name', BUTTON_CARD],
  ['a typing mistake in a rule of the defaults', { 'defaults.yaml': [['text: { font-size:', 'text: { font-sizep:']] }, 'defaults-rule-line', 'defaults.yaml'],
  ['a typing mistake in the space around a card', { 'overlays.shared.alert-question.yaml': [['container: { max:', 'container: { maxx:']] }, 'scope', 'overlays.shared.alert-question.yaml'],
  ['a word as a heading of the defaults', at('defaults.yaml', /^behavior:\n(  .*\n)+/m, 'behavior: zzz\n'), 'wrong-kind', 'defaults.yaml'],
  ['field words without "words"', at(FIELD_LIST, /^words:$/m, 'other:'), 'list-heading-missing', FIELD_LIST],
  ['field words as a word', { [FIELD_LIST]: '# Daniel changes this.\nwords: zzz\n' }, 'list-heading-missing', FIELD_LIST],
  ['a field whose words are no list', at(FIELD_LIST, /^  align-content:.*$/m, '  align-content: zzz'), 'list-entry', FIELD_LIST],
  ['a card with no id', at(BUTTON_CARD, /^id:.*\n/m, ''), 'card-line-missing', BUTTON_CARD],
  ['a card with a wrong id', at(BUTTON_CARD, /^id:.*$/m, 'id: zzz'), 'file-name', BUTTON_CARD],
  ...['tier', 'lifecycle', 'isVariantOf', 'id'].map((line) => [`"undecided" as the ${line} of a card`, at(BUTTON_CARD, new RegExp(`^${line}:.*$`, 'm'), `${line}: undecided`), 'undecided-outside-motion', BUTTON_CARD]),
  ...['slots', 'props', 'fixed'].map((line) => [`"undecided" as all the ${line} of a card`, at(BUTTON_CARD, new RegExp(`^${line}:.*\\n( .*\\n|\\n)+`, 'm'), `${line}: undecided\n`), 'wrong-kind', BUTTON_CARD]),
  ['"undecided" as the examples of a card', at(BUTTON_CARD, /^examples:.*\n( .*\n)+/m, 'examples: undecided\n'), 'undecided-outside-motion', BUTTON_CARD],
  ['a list as a look', { 'layerStyles.yaml': [[/^cloud-rest:\n(  .*\n)+/m.exec(readFileSync(path.join(repo, 'recipes/layerStyles.yaml'), 'utf8'))[0], 'cloud-rest: [zzz]\n']] }, 'wrong-kind', 'layerStyles.yaml'],
  ['a list as needs-from-host of a piece', at('glass.yaml', /^needs-from-host:\n(  .*\n?)+/m, 'needs-from-host: [zzz]\n'), 'wrong-kind', 'glass.yaml'],
  ['a word as a heading that a rule of the defaults changes', at('defaults.yaml', /^text:\n(  .*\n)+/m, 'text: zzz\n'), 'wrong-kind', 'defaults.yaml'],
  ['a wrong id on a piece that is linked by it', at('glass.yaml', /^id:.*$/m, 'id: zzz'), 'pieces-entry-missing', 'glass.yaml'],
  ['a map as the id of a piece that is linked by it', at('glass.yaml', /^id:.*$/m, 'id: { zzz: zzz }'), 'wrong-kind', 'glass.yaml'],
  ['"undecided" as the id of a piece', at(CLOUD_PIECE, /^id:.*$/m, 'id: undecided'), 'undecided-outside-motion', CLOUD_PIECE],
  ['a card with a wrong id that starts with another tier word', at(BUTTON_CARD, /^id:.*$/m, 'id: overlays.shared.button'), 'file-name', BUTTON_CARD],
  ['a piece with a wrong id that starts with another tier word', at(CLOUD_PIECE, /^id:.*$/m, 'id: overlays.shared.input.cloud'), 'pieces-entry-missing', CLOUD_PIECE],
  ['a piece whose file name is no id, with another tier word', at('glass.yaml', /^id:.*$/m, 'id: controls.shared.glass'), 'pieces-entry-missing', 'glass.yaml'],
  ['a piece with a wrong id', at(CLOUD_PIECE, /^id:.*$/m, 'id: zzz'), 'pieces-entry-missing', CLOUD_PIECE],
  ['a map as the tier of a piece', at(CLOUD_PIECE, /^tier:.*$/m, 'tier: { zzz: zzz }'), 'wrong-kind', CLOUD_PIECE],
  ['a map as the id of a piece', at(CLOUD_PIECE, /^id:.*$/m, 'id: { zzz: zzz }'), 'wrong-kind', CLOUD_PIECE],
  ['a piece with no tier', at(CLOUD_PIECE, /^tier:.*\n/m, ''), 'piece-line-missing', CLOUD_PIECE],
  ['a piece with no description', at(CLOUD_PIECE, /^description:.*\n/m, ''), 'piece-line-missing', CLOUD_PIECE],
];
for (const [name, changes, rule, file] of ONE_FINDING) {
  test(`${name} gives one finding`, () => {
    const found = damaged(changes).findings;
    assert.deepEqual(found.map((finding) => [finding.rule, finding.file]), [[rule, file]], JSON.stringify(rows(found)));
  });
}

test('a line name with a typing error gives the missing line and the unknown one', () => {
  assert.deepEqual(findings(change(GOOD, 'fixed:', 'Fixed:')).map((finding) => finding.rule).sort(), ['card-line-missing', 'card-line-unknown']);
});

for (const value of ['banana: undecided', 'banana:', 'banana: [a]']) {
  test(`a new line "${value}" at the end of a card gives the unknown line`, () => {
    const text = readFileSync(path.join(repo, 'recipes', BUTTON_CARD), 'utf8');
    const found = damaged({ [BUTTON_CARD]: `${text}\n${value}\n` }).findings;
    assert.deepEqual(found.map((finding) => finding.rule), ['card-line-unknown'], JSON.stringify(rows(found)));
  });
}

test('an undecided unknown line under "fixed" gives the unknown line', () => {
  assert.deepEqual(findings(change(GOOD, 'fixed:\n', 'fixed:\n  banana: undecided\n')).map((finding) => finding.rule), ['fixed-line-unknown']);
});

test('a draft with "undecided" says nothing of that line, and each other rule still speaks', () => {
  const open = change(GOOD, 'default: lg }', 'default: undecided }');
  const wrong = change(open, 'platform: shared', 'platform: zzz');
  assert.deepEqual(findings(open, { draft: true }), []);
  assert.deepEqual(findings(wrong, { draft: true }).map((finding) => finding.rule), ['platform']);
});

test('the filter never leaves nothing of the findings of one place', () => {
  const rules = [...RULES.keys()];
  const at = (rule, steps) => Object.defineProperty({ rule, file: 'a.yaml', line: 1, idMayBeWrong: true }, 'steps', { value: steps });
  const empty = [];
  for (const one of rules) {
    for (const two of rules) {
      for (const [above, below] of [[['a'], ['a']], [['a'], ['a', 'b']], [['id'], ['id']], [['id'], ['id', 'b']]]) {
        for (const pair of [[at(one, above), at(two, below)], [at(two, below), at(one, above)]]) {
          if (!visible(pair).length) empty.push(`${one} ${above.join('.')} + ${two} ${below.join('.')}`);
        }
      }
    }
  }
  assert.deepEqual(empty.slice(0, 5), [], `${empty.length} pairs come out empty`);
});

for (const [name, to] of [['a word', 'zzz'], ['a number', '7'], ['"undecided"', 'undecided'], ['nothing', '']]) {
  test(`${name} in the place of the map of a family gives one finding`, () => {
    const found = damaged(at('allowed.yaml', /^  primitives\.shared\.glass:.*\n(    .*\n)*/m, `  primitives.shared.glass: ${to}\n`)).findings;
    assert.equal(found.length, 1, JSON.stringify(rows(found)));
  });
}

test('while shapes.yaml has a fault, no shape is named as unused', () => {
  const found = damaged({ 'shapes.yaml': [['\nshapes:\n', '\nshapes:\n  spare: { made-for: a test }\n']] }).findings;
  assert.deepEqual(found.map((finding) => finding.rule), ['shape-line-missing'], JSON.stringify(rows(found)));
});

test('undecided passes only for motion', () => {
  assert.deepEqual(damaged({ 'glass.yaml': [['  backdrop-filter:\n', '  transition: undecided\n  backdrop-filter:\n']], 'pieces.yaml': [['  primitives.shared.glass:\n', '  primitives.shared.glass:\n    - "styles > transition"\n']] }).findings, []);
  const found = damaged({ 'defaults.yaml': [['  text-shadow: none', '  text-shadow: undecided']] }).findings;
  assert.deepEqual(rows(found).map(([rule, file]) => [rule, file]), [['undecided-outside-motion', 'defaults.yaml']]);
});

test('each rule name of the unit has a bad file', () => {
  const unit = path.join(repo, 'atelier-engine/card-format');
  const source = readdirSync(unit).filter((file) => file !== 'rules.mjs').map((file) => readFileSync(path.join(unit, file), 'utf8')).join('\n');
  const named = [...source.matchAll(/(?:(?:report|say|fault|whole\(file,|report1|report\([^()]*\))\(|rule: |oneOf\('\w+', (?:PLATFORMS|\[[^\]]*\]), )'([a-z]+-[a-z-]+|[a-z]+)'/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(named)].filter((rule) => (rule.includes('-') || RULES.has(rule)) && !Object.hasOwn(BAD, rule) && !Object.hasOwn(FOLDER_BAD, rule)), []);
});

test('each rule name points to words of the README', () => {
  const readme = readFileSync(path.join(repo, 'recipes/README.md'), 'utf8');
  assert.deepEqual([...RULES.keys()].sort(), [...Object.keys(BAD), ...Object.keys(FOLDER_BAD)].filter((rule, at, all) => all.indexOf(rule) === at).sort());
  assert.deepEqual([...RULES.values()].filter((words) => words !== null && !readme.includes(words)), []);
  assert.deepEqual([...RULES].filter(([, words]) => words === null).map(([rule]) => rule), ['token-catalog']);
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
  assert.deepEqual(findings(text).map(({ rule }) => rule), ['undecided-outside-motion']);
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

test('the real folder gives no finding', () => {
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

// ---------------------------------------------------------------- a name that a list does not know

const realText = (file) => readFileSync(path.join(repo, 'recipes', file), 'utf8');

// [what, the list, the text to replace, the new text]. The finding is on the line of the new name.
const UNKNOWN = [
  ['a heading', 'pieces.yaml', 'pieces:\n', 'zzz: {}\npieces:\n', 'zzz: {}'],
  ['a misspelled heading that a list can do without', 'allowed.yaml', 'written-by-hand: []', 'written-by-hans: []', 'written-by-hans'],
  ['a field of field-words.yaml that is no CSS name', 'field-words.yaml', '  cursor: [', '  cursr: [', 'cursr'],
  ['a field of the layout numbers that is no CSS name', 'field-words.yaml', '  top: ["100%"]', '  top: ["100%"]\n  topp: ["100%"]', 'topp'],
  ['a made-for name that is no group', 'scopes.yaml', '  base.color: a colour', '  base.colr: a colour', 'base.colr'],
  ['a field of a row of scopes.yaml', 'scopes.yaml', '- { properties: [font-family],', '- { tkes: [], properties: [font-family],', 'tkes'],
  ['a function that no row takes', 'scopes.yaml', '  saturate(): {', '  saturat(): { first: [base.saturation] }\n  saturate(): {', 'saturat():'],
  ['a part of a function', 'scopes.yaml', 'saturate(): { first:', 'saturate(): { frist: [base.saturation], first:', 'frist'],
  ['a field of a row of allowed.yaml', 'allowed.yaml', 'written-by-hand: []', 'written-by-hand:\n  - { card: a, line: b, reason: c, why: d }', 'why: d'],
  ['a family that is no group', 'allowed.yaml', '  primitives.shared.menuFeather: {}', '  primitives.shared.menuFether: {}', 'menuFether'],
  ['a value of a family that the catalog does not have', 'allowed.yaml', '  primitives.shared.menuFeather: {}', '  primitives.shared.menuFeather: { zzz: a reason }', 'zzz: a reason'],
  ['a line of a shape', 'shapes.yaml', '  tint:\n', '  tint:\n    slot: {}\n', 'slot: {}'],
];
for (const [what, file, from, to, mark] of UNKNOWN) {
  test(`${what} gives one finding on its line`, () => {
    const { findings: found, text } = damaged({ [file]: [[from, to]] });
    assert.deepEqual(rows(found), [['list-name-unknown', file, lineOf(text(file), mark)]], JSON.stringify(found));
    assert.ok(found[0].what && found[0].fix);
  });
}

test('an unknown name gets the likely one', () => {
  const [found] = damaged({ 'shapes.yaml': [['  tint:\n', '  tint:\n    slot: {}\n']] }).findings;
  assert.match(found.fix, /Did you mean slots\?/);
});

test('a misspelled line of the format check is a missing word, with the likely one', () => {
  const found = damaged({ 'words.yaml': [['  slots: {', '  slotz: {']] }).findings;
  assert.deepEqual(found.map((finding) => finding.rule), ['word-missing'], JSON.stringify(rows(found)));
  assert.match(found[0].fix, /Did you mean slotz\?/);
});

for (const word of ['id', 'part', 'hover', 'styles', 'trigger', 'when', 'precedence', 'confirming', 'role', 'text', 'free-content', 'string', 'aria-setsize', '::before', 'shape']) {
  test(`the word "${word}" cannot leave words.yaml`, () => {
    const document = parseDocument(realText('words.yaml'));
    assert.ok(document.getIn(['words', word]), word);
    document.deleteIn(['words', word]);
    const found = damaged({ 'words.yaml': String(document) }).findings.filter((finding) => finding.file === 'words.yaml');
    assert.deepEqual(found.map((finding) => finding.rule), ['word-missing'], JSON.stringify(rows(found)));
  });
}

// A mistake that the check named before keeps that one finding, and gets no second one.
const NAMED_BEFORE = [
  ['a misspelled heading that a list needs', 'words.yaml', 'words:\n', 'wordz:\n', 'list-heading-missing'],
  ['a misspelled ceiling', 'shapes.yaml', 'ceiling: 30', 'ceilin: 30', 'shapes-ceiling'],
  ['a misspelled line of a shape', 'shapes.yaml', '  tint:\n    made-for:', '  tint:\n    made-fr:', 'shape-line-missing'],
  ['a misspelled field of a row of scopes.yaml', 'scopes.yaml', 'takes: [base.type.family]', 'take: [base.type.family]', 'list-entry'],
  ['a misspelled field of a row of allowed.yaml', 'allowed.yaml', '    reason: agreed', '    reson: agreed', 'allowed-entry'],
  ['a misspelled heading of the rows of scopes.yaml', 'scopes.yaml', '\nscopes:\n', '\nscopez:\n', 'list-heading-missing'],
  ['a misspelled field of the only row that takes a function', 'scopes.yaml', 'takes: [linear-gradient()', 'take: [linear-gradient()', 'list-entry'],
  ['a misspelled value of a family', 'allowed.yaml', '    sage: the sage', '    sag: the sage', 'value-unused'],
];
for (const [what, file, from, to, rule] of NAMED_BEFORE) {
  test(`${what} keeps its one finding`, () => {
    const found = damaged({ [file]: [[from, to]] }).findings.filter((finding) => finding.file === file);
    assert.deepEqual(found.map((finding) => finding.rule), [rule], JSON.stringify(rows(found)));
  });
}

test('an unknown name in allowed.yaml hides no finding of a card', () => {
  const found = damaged({ 'allowed.yaml': [['\nowed:', '\nowd:']] }).findings;
  assert.deepEqual([...new Set(found.map((finding) => finding.rule))].sort(), ['link-up-tier', 'list-name-unknown'], JSON.stringify(rows(found)));
});

// The headings and the rows come from the real lists, so a new list, heading or kind of row is tried by itself.
// A place that takes any name is named here, with the reason. The names of words.yaml and of the shapes are open too;
// a try there is refused for its value, and an unused shape or word does no harm to the lines that are there.
const OPEN_NAMES = { 'pieces.yaml > pieces': 'each name is a piece, a look or the defaults, and those that are there must be in it' };
test('each heading and each kind of row of the real lists refuses a name that it does not know', () => {
  const passed = new Set();
  const tried = new Set();
  const judged = (file, document) => damaged({ [file]: String(document) }).findings.length;
  for (const file of LISTS) {
    const text = realText(file);
    const visit = (node, steps, kind) => {
      if (isSeq(node)) node.items.forEach((item, index) => visit(item, [...steps, index], `${kind} > *`));
      if (!isMap(node)) return;
      // One try for each kind of row: the rows of a list, and the entries under one heading.
      if (!tried.has(kind)) {
        tried.add(kind);
        const document = parseDocument(text);
        document.setIn([...steps, 'zzz-no-line'], document.createNode(['zzz']));
        if (!judged(file, document)) passed.add(kind);
      }
      for (const { key, value } of node.items) visit(value, [...steps, key.value], steps.length === 1 ? `${kind} > *` : `${kind} > ${key.value}`);
    };
    const document = parseDocument(text);
    visit(document.contents, [], file);
    for (const { key } of document.contents.items) {
      const renamed = parseDocument(text);
      renamed.contents.items.find((pair) => pair.key.value === key.value).key = renamed.createNode(`${key.value}x`);
      assert.ok(judged(file, renamed), `${file}: the heading ${key.value}x passes`);
    }
  }
  assert.ok(tried.size > LISTS.length, [...tried].join());
  assert.deepEqual([...passed].sort(), Object.keys(OPEN_NAMES));
});

// The check compares names against a list or the catalog. With nothing to read there, it refuses no name.
test('a source that cannot be read, or holds nothing, refuses no name that is spelled right', () => {
  const refused = [];
  const judge = (what, found) => {
    for (const { rule, file, what: said } of found) if (rule === 'list-name-unknown' || rule === 'word-missing') refused.push(`${what}: ${file}: ${said}`);
  };
  for (const file of LISTS) {
    for (const { key } of parseDocument(realText(file)).contents.items) {
      for (const [kind, value] of [['another kind', 'zzz'], ['nothing', null], ['an empty list', []], ['an empty map', {}]]) {
        // words.yaml with an empty map is read, and then each word is gone.
        if (file === 'words.yaml' && kind === 'an empty map') continue;
        const document = parseDocument(realText(file));
        document.set(key.value, document.createNode(value));
        judge(`${file} ${key.value} as ${kind}`, damaged({ [file]: String(document) }).findings);
      }
    }
    judge(`${file} is no YAML`, damaged({ [file]: '# Daniel changes this.\n: [\n' }).findings);
  }
  const none = { values: new Map(), groups: new Set(), glyphs: new Set() };
  for (const [what, problems] of [['a catalog that cannot be read', ['zzz']], ['an empty catalog', []]]) {
    judge(what, checkFormat(path.join(repo, 'recipes'), { catalog: { ...none, problems } }));
  }
  assert.deepEqual(refused.slice(0, 8), [], `${refused.length} right names are refused`);
});

// Each function that a row of scopes.yaml or a part of a function takes is listed under "functions", and the other way.
const SCOPES_FILE = 'scopes.yaml';
const NAMES_OF_SCOPES = [
  ['a property that is no CSS name', '[font-family]', '[font-familx]', ['font-familx']],
  ['a function that "functions" does not list', 'takes: [base.color, color-mix()]', 'takes: [base.color, color-mix(), made-up()]', ['made-up()']],
  ['a function in a part that "functions" does not list', 'number: [base.opacity] }', 'number: [base.opacity, made-up()] }', ['made-up()']],
  // The heading is wrong, and many rows are right: one finding, at the heading.
  ['a misspelled heading of a function that many places take', '  color-mix(): {', '  color-mux(): {', ['color-mux(): {']],
];
for (const [what, from, to, marks] of NAMES_OF_SCOPES) {
  test(`${what} is named where it is`, () => {
    const text = realText(SCOPES_FILE);
    assert.ok(text.includes(from), from);
    const changed = text.replace(from, () => to);
    const found = damaged({ [SCOPES_FILE]: changed }).findings.filter((finding) => finding.file === SCOPES_FILE);
    assert.deepEqual(rows(found), marks.map((mark) => ['list-name-unknown', SCOPES_FILE, lineOf(changed, mark)]), JSON.stringify(found));
  });
}

test('every property and every function of the rows is judged, each on its own', () => {
  const document = parseDocument(realText(SCOPES_FILE));
  let renamed = 0;
  for (const row of document.get('scopes').items) {
    for (const item of row.get('properties').items) { item.value = `${item.value}x`; renamed += 1; }
    row.get('takes').add('made-up()');
    renamed += 1;
  }
  const found = damaged({ [SCOPES_FILE]: String(document) }).findings.filter((finding) => finding.rule === 'list-name-unknown' && finding.file === SCOPES_FILE);
  assert.ok(renamed > 100, String(renamed));
  assert.equal(found.length, renamed);
});

// The names that a list has a place for. Every other name under a heading is data, and one of them stands for all.
const TABLE_NAMES = {
  'scopes.yaml': ['properties', 'takes', ...FUNCTION_PARTS],
  'allowed.yaml': Object.values(ALLOWED_ROWS).flat(),
  'shapes.yaml': SHAPE_LINES,
  'words.yaml': ['where', 'source', 'status'],
};
// The table has no place in defaults.yaml, so there one heading stands for all.
const placeName = (file, name, depth) => ((depth === 0 && file !== DEFAULTS) || (depth > 1 && TABLE_NAMES[file]?.includes(name)) ? name : '*');

// Each kind of key and of value comes from the real lists, so a new kind of place is tried by itself.
// A kind that takes any name is named here, with the reason.
const FREE_PLACES = [
  [/^aria-names\.yaml > (names|roles) > \* \(value\)$/, 'the list that the names are judged against'],
  [/^css-properties\.yaml > properties > \* \(value\)$/, 'the list that the names are judged against'],
  [/^field-words\.yaml > (words|layout-numbers-not-ruled) > \* > \* \(value\)$/, 'a published word that a field takes'],
  [/^words\.yaml > words > \* > (where|source|status) \(value\)$/, 'a sentence'],
  [/^scopes\.yaml > made-for > \* \(value\)$/, 'a sentence: what a group is made for'],
  [/^shapes\.yaml > shapes > \* > made-for \(value\)$/, 'a sentence: what a shape is made for'],
  [/^shapes\.yaml > shapes > \* > text \(value\)$/, 'a formula, not a name'],
  [/^allowed\.yaml > .*reason \(value\)$|^allowed\.yaml > families > \* > [^>]+ \(value\)$/, 'a sentence: the reason'],
];
test('each kind of name in the real lists gives a finding when it is misspelled', () => {
  const typo = (name) => {
    const [, stem, call] = /^(.*?)(\(\))?$/s.exec(name);
    return `${stem.slice(0, -1)}${stem.endsWith('x') ? 'y' : 'x'}${call ?? ''}`;
  };
  const silent = [];
  const tried = new Set();
  for (const file of LISTS.filter((name) => name !== DEFAULTS)) {
    const text = realText(file);
    // `at` picks the scalar of a fresh document, so that one name is changed at a time.
    const attempt = (kind, at) => {
      const name = at(parseDocument(text)).value;
      if (typeof name !== 'string') return;
      const id = name.endsWith('()') ? `${kind} of a function` : kind;
      if (tried.has(id)) return;
      tried.add(id);
      const document = parseDocument(text);
      at(document).value = typo(name);
      if (!damaged({ [file]: String(document) }).findings.length && !FREE_PLACES.some(([place]) => place.test(kind))) silent.push(`${kind}: ${name}`);
    };
    // The entries under a heading and the items of a list are one kind each.
    const visit = (node, steps, kind, depth) => {
      if (isSeq(node)) node.items.forEach((item, index) => visit(item, [...steps, index], `${kind} > *`, depth + 1));
      else if (isMap(node)) node.items.forEach((pair, index) => {
        const name = placeName(file, pair.key.value, depth);
        attempt(`${kind} > ${name} (key)`, (document) => (steps.length ? document.getIn(steps, true) : document.contents).items[index].key);
        visit(pair.value, [...steps, pair.key.value], `${kind} > ${name}`, depth + 1);
      });
      else attempt(`${kind} (value)`, (document) => document.getIn(steps, true));
    };
    visit(parseDocument(text).contents, [], file, 0);
  }
  assert.ok(tried.size > 40, String(tried.size));
  assert.deepEqual(silent, []);
});

// A person can type any shape at any place. Every kind of node of the real lists gets every other shape.
const PUT = 'zz-put';
const SHAPES_TO_PUT = [
  ['a map', () => ({ [PUT]: PUT })], ['a map with an empty value', () => ({ [PUT]: null })],
  ['a list', () => [PUT]], ['a list in a list', () => [[PUT]]],
  ['a word', () => PUT], ['a number', () => 7], ['true', () => true], ['null', () => null],
  // The same names in the other brackets: {a, b} for [a, b], [a, b] for a map, and {a} for a.
  ['its names in the other brackets', (old) => (Array.isArray(old) ? Object.fromEntries(old.map((item) => [String(item), null]))
    : old && typeof old === 'object' ? Object.keys(old) : { [String(old)]: null })],
];
const namesIn = (value) => (value && typeof value === 'object'
  ? Object.entries(value).flatMap(([name, item]) => [name, ...namesIn(item)]) : [String(value)]);

test('no shape at any place of the real lists stops the check or gets a right name refused', () => {
  // The lists and no card: the shapes are put into the lists, and reading all the cards for each try is slow.
  const small = path.join(mkdtempSync(path.join(tmpdir(), 'card-format-')), 'recipes');
  for (const name of LISTS) cpSync(path.join(repo, 'recipes', name), path.join(small, name));
  const bad = [];
  let tries = 0;
  for (const file of LISTS) {
    const text = realText(file);
    const kinds = new Map();
    const visit = (node, steps, kind, depth) => {
      if (!kinds.has(kind)) kinds.set(kind, steps);
      if (isSeq(node)) node.items.forEach((item, index) => visit(item, [...steps, index], `${kind} > *`, depth + 1));
      else if (isMap(node)) node.items.forEach((pair) => visit(pair.value, [...steps, pair.key.value], `${kind} > ${placeName(file, pair.key.value, depth)}`, depth + 1));
    };
    visit(parseDocument(text).contents, [], file, 0);
    for (const [kind, steps] of kinds) {
      for (const [shape, make] of SHAPES_TO_PUT) {
        const document = parseDocument(text);
        const node = steps.length ? document.getIn(steps, true) : document.contents;
        const old = node?.toJSON() ?? null;
        const put = document.createNode(make(old));
        if (steps.length) document.setIn(steps, put);
        else document.contents = put;
        tries += 1;
        let found;
        writeFileSync(path.join(small, file), String(document));
        try {
          found = checkFormat(small, { catalog });
        } catch (error) {
          bad.push(`${kind}, ${shape}: ${error.message}`);
          continue;
        }
        for (const finding of found.filter((one) => one.rule === 'list-name-unknown')) {
          const name = /^"(.*?)" is not /s.exec(finding.what)[1];
          const inside = finding.file === file && steps.every((step, at) => finding.steps[at] === String(step));
          // Inside the new node only a put name is wrong. Elsewhere, only a name that the old node listed.
          if (inside ? name !== PUT : name !== PUT && !namesIn(old).includes(name)) bad.push(`${kind}, ${shape}: ${finding.what}`);
        }
      }
    }
    writeFileSync(path.join(small, file), text);
  }
  assert.ok(tries > 300, String(tries));
  assert.deepEqual(bad, []);
});

// [what, the list, the steps to the node, the shape put there, the sentence of the finding].
// `null`: the rule that reads the list speaks at this node already (`list-entry`), so the list check says nothing.
const WRONG_SHAPES = [
  ['the properties of a row in braces', 'scopes.yaml', ['scopes', 0, 'properties'], { 'font-family': null }, null],
  ['what a row takes in braces', 'scopes.yaml', ['scopes', 0, 'takes'], { 'base.type.family': null }, null],
  ['a part of a function in braces', 'scopes.yaml', ['functions', 'blur()', 'first'], { 'base.blur': null }, null],
  ['one name where a list of names belongs', 'scopes.yaml', ['scopes', 0, 'takes'], 'base.type.family', null],
  ['a list where a name belongs', 'scopes.yaml', ['scopes', 0, 'properties', 0], ['font-family'], null],
  ['a word for made-for', 'scopes.yaml', ['made-for'], 'zz-put', 'made-for is one value, and a map belongs here.'],
  ['a list for the parts of a function', 'scopes.yaml', ['functions', 'blur()'], ['zz-put'], 'functions > blur() is a list, and a map belongs here.'],
  ['a word for the parts of a function', 'scopes.yaml', ['functions', 'blur()'], 'zz-put', 'functions > blur() is one value, and a map belongs here.'],
  ['a word for the layout numbers', 'field-words.yaml', ['layout-numbers-not-ruled'], 'zz-put', 'layout-numbers-not-ruled is one value, and a map belongs here.'],
  ['a map for the values of a layout number', 'field-words.yaml', ['layout-numbers-not-ruled', 'top'], { 'zz-put': 'x' }, 'layout-numbers-not-ruled > top is a map, and a list belongs here.'],
  ['a word for the values of a layout number', 'field-words.yaml', ['layout-numbers-not-ruled', 'top'], 'zz-put', 'layout-numbers-not-ruled > top is one value, and a list belongs here.'],
];
for (const [what, file, steps, shape, sentence] of WRONG_SHAPES) {
  test(`${what} gives one finding at that node`, () => {
    const document = parseDocument(realText(file));
    assert.ok(document.getIn(steps, true), steps.join(' > '));
    document.setIn(steps, document.createNode(shape));
    const there = damaged({ [file]: String(document) }).findings
      .filter((finding) => finding.file === file && steps.every((step, at) => finding.steps[at] === String(step)));
    assert.deepEqual(there.map((finding) => finding.rule), [sentence ? 'wrong-kind' : 'list-entry']);
    if (sentence) assert.equal(there[0].what, sentence);
  });
}
