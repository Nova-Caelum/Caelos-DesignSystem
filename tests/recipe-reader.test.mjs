import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkCard, cssValue, followLinks, loadCatalog, loadRecipes, parseYaml, unusedValues,
} from '../atelier-engine/lib/recipe.mjs';
import { FIELD, withCards } from './helpers/new-card.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(root, 'tests/fixtures/recipes');
const json = (file) => JSON.parse(readFileSync(path.join(fixtures, file), 'utf8'));
const parity = json('parity.json.fixture');
const catalogFromSnapshot = ({ values, groups, glyphs }) => (
  { values: new Map(values), groups: new Set(groups), glyphs: new Set(glyphs) }
);
// The parity cases were recorded against these cards and these catalog values. Both are frozen here,
// so that a later, legitimate change to either does not change what the recorded cases mean.
const frozen = loadRecipes(path.join(fixtures, 'frozen'), { catalog: catalogFromSnapshot(json('catalog.json.fixture')) });
const cardNamed = (short) => frozen.cards.get([...frozen.cards.keys()].find((id) => id.split('.').at(-1) === short));

test('the fixture holds the 80 cases', () => {
  const count = Object.values(parity).reduce((sum, cases) => sum + cases.length, 0);
  assert.equal(count, 80);
});

test('the frozen folder loads with no problem', () => {
  assert.deepEqual(frozen.problems, []);
  assert.equal(frozen.cards.size, 7);
});

for (const { card, messages } of parity.accepted) {
  test(`parity, accepted card: ${card}`, () => {
    assert.deepEqual(checkCard(cardNamed(card), frozen.context), messages);
  });
}

for (const { name, card, messages } of parity.wrong) {
  test(`parity, wrong card: ${name}`, () => {
    assert.deepEqual(checkCard(card, frozen.context), messages);
  });
}

for (const { name, start, pieces, values, messages } of parity.links) {
  test(`parity, broken link: ${name}`, () => {
    const lib = new Map(frozen.lib);
    for (const [id, piece] of Object.entries(pieces)) lib.set(id, piece);
    const catalog = new Map(frozen.catalog.values);
    for (const [id, value] of Object.entries(values)) catalog.set(id, value);
    const source = { lib, values: catalog, context: frozen.context };
    const found = start ? followLinks(start, source).problems : [];
    assert.deepEqual([...found, ...unusedValues(source)], messages);
  });
}

for (const { card, yaml, messages } of parity.fit) {
  test(`parity, a very different component: ${card}`, () => {
    const parsed = parseYaml(yaml);
    assert.deepEqual(parsed.problems, []);
    assert.deepEqual(checkCard(parsed.data, frozen.context), messages);
  });
}

function folder(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'recipe-reader-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, 'recipes'), directory, { recursive: true });
  return directory;
}
const catalog = loadCatalog(path.join(root, 'token_catalog'));
const read = (directory) => loadRecipes(directory, { catalog });
const problems = (directory) => read(directory).problems.map(({ file, message }) => `${file}: ${message}`);
const answer = 'controls.shared.button-answer';
const source = readFileSync(path.join(root, 'recipes', `${answer}.yaml`), 'utf8');

test('the repository cards load with no problem, down to tier 0', () => {
  assert.deepEqual(problems(path.join(root, 'recipes')), []);
});

test('a card with a new id is found and checked with no code change', (t) => {
  const directory = folder(t);
  const id = 'controls.shared.other-answer';
  writeFileSync(path.join(directory, `${id}.yaml`), source.replace(`id: ${answer}`, `id: ${id}`));
  assert.deepEqual(problems(directory), []);
  assert.ok(read(directory).cards.has(id));
  writeFileSync(path.join(directory, `${id}.yaml`), source.replace(`id: ${answer}`, `id: ${id}`).replace('tier: 2', 'tier: 2\ncolour: red'));
  assert.deepEqual(problems(directory), [`${id}.yaml: ${id}: colour: not a word in our list`]);
});

const wrongFiles = [
  ['two cards with one id', 'controls.shared.copy.yaml', source, /two cards have the id controls\.shared\.button-answer/],
  ['a file name that is not the id', 'controls.shared.other.yaml', source.replace(`id: ${answer}`, 'id: controls.shared.else'), /the file must be named controls\.shared\.else\.yaml/],
  ['YAML that does not parse', 'broken.yaml', 'id: [', /not readable YAML/],
  ['a YAML alias', 'alias.yaml', 'id: &a x\nfixed: { b: *a }\n', /YAML aliases are not allowed/],
  ['a YAML tag', 'tag.yaml', 'id: !!str x\nfixed: {}\n', /YAML tags are not allowed/],
  ['a repeated key', 'twice.yaml', 'id: x\nid: y\nfixed: {}\n', /Map keys must be unique/],
  ['two documents in one file', 'two.yaml', 'id: x\n---\nid: y\n', /not readable YAML/],
  ['a card in JSON', 'controls.shared.thing.json', '{"id":"controls.shared.thing"}', /a card is one YAML file named <id>\.yaml/],
  ['a card with the other ending', 'controls.shared.thing.yml', 'id: controls.shared.thing', /a card is one YAML file named <id>\.yaml/],
];
for (const [name, file, text, expected] of wrongFiles) {
  test(`the reader refuses ${name}`, (t) => {
    const directory = folder(t);
    writeFileSync(path.join(directory, file), text);
    const found = problems(directory);
    assert.ok(found.some((line) => line.startsWith(`${file}: `) && expected.test(line)), found.join('\n'));
  });
}

test('a field with hidden words shows its placeholder, and with none it is refused as a Button with no icon is', () => {
  const holder = (slots) => `id: patterns.shared.ask
isVariantOf: none
description: One field.
tier: 4
platform: desktop
lifecycle: draft
slots: none
props: none
examples:
  default: {}
fixed:
  anatomy:
    root: { contains: [input] }
    input: { component: controls.shared.one-line, slots: ${slots}, props: { isLabelHidden: true } }
`;
  const said = (slots) => withCards([FIELD, holder(slots)]).problems.map(({ file, message }) => `${file}: ${message}`);
  assert.deepEqual(said('{ label: Name, placeholder: Your name }'), []);
  assert.deepEqual(said('{ label: Name }'), ['patterns.shared.ask.yaml: patterns.shared.ask: input: the words are hidden and there is no placeholder']);
});

test('the reader refuses a link from a card to a card of a higher tier', (t) => {
  const directory = folder(t);
  const id = 'primitives.shared.icon';
  const file = path.join(directory, `${id}.yaml`);
  writeFileSync(file, readFileSync(file, 'utf8').replace('  anatomy:\n    root:\n', `  anatomy:\n    root:\n      component: ${answer}\n`));
  assert.ok(problems(directory).some((line) => line.includes(`links up a tier, to the card ${answer}`)), problems(directory).join('\n'));
});

test('the reader refuses a symlink, a missing rule file and a missing folder', (t) => {
  const directory = folder(t);
  renameSync(path.join(directory, `${answer}.yaml`), path.join(directory, 'moved.txt'));
  symlinkSync('moved.txt', path.join(directory, `${answer}.yaml`));
  assert.ok(problems(directory).some((line) => line.startsWith(`${answer}.yaml: `) && line.includes('symlink')));
  unlinkSync(path.join(directory, 'words.csv'));
  assert.ok(problems(directory).some((line) => line.startsWith('words.csv: ') && line.includes('missing')));
  assert.match(problems(path.join(directory, 'absent'))[0], /no recipes folder/);
});

test('a file that is not shaped like a card becomes a problem, not a crash', (t) => {
  const directory = folder(t);
  writeFileSync(path.join(directory, 'odd.yaml'), 'id: odd\nfixed: { anatomy: { root: [1] }, rules: 3 }\n');
  writeFileSync(path.join(directory, 'list.yaml'), '- one\n');
  const found = problems(directory);
  assert.ok(found.some((line) => line.startsWith('odd.yaml: ')), found.join('\n'));
  assert.ok(found.some((line) => line.startsWith('list.yaml: ')), found.join('\n'));
});

test('a catalog entry with no card can be the sibling of a card', () => {
  const card = structuredClone(cardNamed('flow-item-menu'));
  card.isVariantOf = 'overlays.shared.menu';
  assert.deepEqual(checkCard(card, frozen.context), []);
  card.isVariantOf = 'overlays.shared.menuu';
  assert.deepEqual(checkCard(card, frozen.context), ['isVariantOf: no recipe named overlays.shared.menuu']);
});

test('the unit of a catalog number comes from the place of use', () => {
  const raw = (link) => ({ 'a.strength': '0.23', 'a.angle': '135', 'a.space': '0.05', 'a.ink': '#000000', 'a.size': '12px' })[link];
  assert.equal(cssValue('color', 'color-mix(in srgb, {a.ink} {a.strength}, transparent)', raw), 'color-mix(in srgb, #000000 23%, transparent)');
  assert.equal(cssValue('color', 'color-mix(in srgb, {a.ink} calc({a.strength} * 2), transparent)', raw), 'color-mix(in srgb, #000000 46%, transparent)');
  assert.equal(cssValue('background-image', 'linear-gradient({a.angle}, {a.ink} {a.strength}, transparent {a.size})', raw), 'linear-gradient(135deg, #000000 23%, transparent 12px)');
  assert.equal(cssValue('background-image', 'radial-gradient({a.strength} {a.size}, {a.ink}, transparent {a.strength})', raw), 'radial-gradient(23% 12px, #000000, transparent 23%)');
  assert.equal(cssValue('letter-spacing', '{a.space}', raw), '0.05em');
  assert.equal(cssValue('opacity', '{a.strength}', raw), '0.23');
  assert.equal(cssValue('width', 'calc({a.size} * {host.overlap})', raw), 'calc(12px * {host.overlap})');
  assert.throws(() => cssValue('width', '{not a link}', raw), /left over/);
});

test('a shared piece cannot carry a line of its own, also when pieces.csv names it', (t) => {
  const directory = folder(t);
  const id = 'controls.shared.sneak';
  writeFileSync(path.join(directory, 'sneak.yaml'), `id: ${id}\ndescription: x\ntier: 2\nstyles: { width: 100% }\nkind: sneak\n`);
  appendFileSync(path.join(directory, 'pieces.csv'), ['id', 'description', 'tier', 'styles > width', 'kind'].map((line) => `${id},${line}\n`).join(''));
  assert.deepEqual(problems(directory), [`sneak.yaml: ${id}: kind: not a word in our list`]);
});

test('cssValue still works a number out when nobody asks for a live one', () => {
  const values = { 'a.b': '0.23', 'a.c': '#fff' };
  assert.equal(cssValue('color', 'color-mix(in srgb, {a.c} {a.b}, transparent)', (link) => values[link]), 'color-mix(in srgb, #fff 23%, transparent)');
  const live = (factors, unit, raw) => `calc(${factors.map((factor) => raw(factor.slice(1, -1))).join(' x ')} @ ${unit})`;
  assert.equal(cssValue('color', 'color-mix(in srgb, {a.c} {a.b}, transparent)', (link) => values[link], live), 'color-mix(in srgb, #fff calc(0.23 @ %), transparent)');
});

// ---------------------------------------------------------------- the scopes: which foundation values a property takes

const permission = 'overlays.shared.alert-permission';
const question = 'overlays.shared.alert-question';
const mix = (strength) => `color-mix(in srgb, {base.color.ready} {${strength}}, transparent)`;
const WORDS = '"{base.type.size.px-13}"';

// The messages after one change in one file of a copy of the folder.
function after(t, file, from, to) {
  const directory = folder(t);
  const name = path.join(directory, file);
  const text = readFileSync(name, 'utf8');
  assert.ok(text.includes(from), `${file} holds ${from}`);
  writeFileSync(name, text.replace(from, to));
  return problems(directory);
}

for (const [name, file, from, to, message] of [
  ['a space as the size of text', `${answer}.yaml`, WORDS, '"{base.space.px-12}"',
    'font-size: base.space.px-12 is made for the space between things, and font-size takes the size of text (base.type.size)'],
  ['a corner as the size of text', `${answer}.yaml`, WORDS, '"{base.radius.px-10}"',
    'font-size: base.radius.px-10 is made for a round corner, and font-size takes the size of text (base.type.size)'],
  ['a value of another type', `${answer}.yaml`, WORDS, '"{base.opacity.fraction-0-5}"',
    'font-size: base.opacity.fraction-0-5 is made for an opacity or the strength of a colour, and font-size takes the size of text (base.type.size)'],
  ['the size of text as a corner', `${answer}.yaml`, 'border-radius: "{base.radius.px-10}"', 'border-radius: "{base.type.size.px-13}"',
    'border-radius: base.type.size.px-13 is made for the size of text, and border-radius takes a round corner (base.radius)'],
  ['the size of text as the size of the space around a card', `${permission}.yaml`, 'container: { max: "{base.size.px-384}" }', 'container: { max: "{base.type.size.px-14}" }',
    'max-width: base.type.size.px-14 is made for the size of text, and max-width takes a width or a height (base.size), the space between things (base.space) or a share of a size (base.ratio)'],
  ['one link of four', `${answer}.yaml`, '{base.space.px-24}"', '{base.radius.px-10}"',
    'padding: base.radius.px-10 is made for a round corner, and padding takes the space between things (base.space)'],
  ['a value of a component, followed to its foundation', `${question}.yaml`, 'font-size: "{overlays.shared.alert.hint-size}"', 'font-size: "{overlays.shared.alert.icon-size}"',
    'font-size: overlays.shared.alert.icon-size is base.size.px-16, made for a width or a height, and font-size takes the size of text (base.type.size)'],
  ['one number of a sum', `${permission}.yaml`, 'padding-left: "calc({overlays.shared.alert.icon-size} +', 'padding-left: "calc({overlays.shared.alert.radius} +',
    'padding-left: overlays.shared.alert.radius is base.radius.xl, made for a round corner, and padding-left takes the space between things (base.space) or a width or a height (base.size)'],
  ['a place in a gradient as a strength', 'layerStyles.yaml', '{base.opacity.fraction-0-26}', '{base.position.fraction-0-48}',
    'border-color: base.position.fraction-0-48 is made for a place in a gradient, and the number in color-mix() takes an opacity or the strength of a colour (base.opacity)'],
  ['a strength as a colour', 'layerStyles.yaml', '{sys.color.danger} {base.opacity.fraction-0-26}', '{base.opacity.fraction-0-26} {base.opacity.fraction-0-26}',
    'border-color: base.opacity.fraction-0-26 is made for an opacity or the strength of a colour, and the colour in color-mix() takes a colour (base.color)'],
  ['a strength as an angle', `${question}.yaml`, 'linear-gradient({base.angle.degrees-125}', 'linear-gradient({base.opacity.fraction-0-5}',
    'background-image: base.opacity.fraction-0-5 is made for an opacity or the strength of a colour, and the first part of linear-gradient() takes the angle of a gradient (base.angle)'],
  ['a strength as a place in a gradient', `${question}.yaml`, ', transparent) {primitives.shared.glass.falloff-at})', ', transparent) {primitives.shared.glass.tint})',
    'background-image: primitives.shared.glass.tint is base.opacity.fraction-0-23, made for an opacity or the strength of a colour, and the number in linear-gradient() takes a place in a gradient (base.position)'],
  ['a space as a blur, in a shared piece', 'primitives.shared.menuFeather.yaml', 'blur({primitives.shared.menuFeather.blur})', 'blur({base.space.px-6})',
    'filter: base.space.px-6 is made for the space between things, and the first part of blur() takes a blur (base.blur)'],
  ['a corner in a shadow', 'layerStyles.yaml', '0 0 {base.blur.px-12}', '0 0 {base.radius.px-11}',
    'box-shadow: base.radius.px-11 is made for a round corner, and box-shadow takes a blur (base.blur), the space between things (base.space), a colour (base.color), color-mix() or a whole shadow (primitives.shared.surface.shadow)'],
  ['a space as the thickness of a line, in a shared piece', 'overlays.shared.alert.yaml', '{overlays.shared.alert.edge-width}', '{base.space.px-1}',
    'border: base.space.px-1 is made for the space between things, and border takes the thickness of a line (base.border), a colour (base.color) or color-mix()'],
  ['a default', 'defaults.yaml', '{primitives.shared.typography.size.label}', '{base.size.px-16}',
    'font-size: base.size.px-16 is made for a width or a height, and font-size takes the size of text (base.type.size)'],
  ['a function in a property that does not take it', `${answer}.yaml`, 'height: auto', `height: "${mix('base.opacity.fraction-0-5')}"`,
    'height: height does not take color-mix(). It takes a width or a height (base.size), the space between things (base.space) or a share of a size (base.ratio)'],
  // No shape writes this function, so the test types the whole formula, on a card, as an author would have to.
  ['a function that has no line', `${answer}.yaml`, 'height: auto', 'height: auto\n      filter: "blur({base.blur.px-12}) brightness({base.opacity.fraction-0-5})"',
    'filter: filter does not take brightness(). It takes blur() or saturate()'],
  ['a property that has no line', `${answer}.yaml`, 'height: auto', 'height: auto\n      rotate: "{base.angle.degrees-100}"',
    'rotate: recipes/scopes.yaml does not say which values rotate takes'],
  ['a link with spaces, which the build would not follow', `${answer}.yaml`, WORDS, '"{ base.space.px-12 }"',
    'font-size: { base.space.px-12 } is not a link'],
  ['a space as the time of a motion', `${answer}.yaml`, 'height: auto', 'height: auto\n      transition-duration: "{base.space.px-12}"',
    'transition-duration: base.space.px-12 is made for the space between things, and transition-duration takes how long a motion takes (base.motion.duration)'],
  ['the time of a motion as its curve', `${answer}.yaml`, 'height: auto', 'height: auto\n      transition-timing-function: "{base.motion.duration.ms-120}"',
    'transition-timing-function: base.motion.duration.ms-120 is made for how long a motion takes, and transition-timing-function takes how the speed of a motion changes (base.motion.easing)'],
  ['a whole group of values', `${answer}.yaml`, 'gap: "{base.space.px-15}"', 'gap: "{base.space}"',
    'gap: base.space is a group of values, and gap takes the space between things (base.space)'],
  ['what our app gives today, by the property that uses it', 'overlays.shared.flow-item-menu.yaml', 'compact: "{base.type.size.px-12}"', 'compact: "{base.space.px-12}"',
    'font-size, needs-from-host text-size: base.space.px-12 is made for the space between things, and font-size takes the size of text (base.type.size)'],
]) {
  test(`a value in a place that it is not made for is refused: ${name}`, (t) => {
    // A change can also leave a catalog value unused. That has its own message.
    const found = after(t, file, from, to).filter((line) => !line.endsWith('is not used'));
    assert.equal(found.length, 1, found.join('\n'));
    assert.ok(found[0].endsWith(`: ${message}`), `${found[0]}\n${message}`);
  });
}

test('a value fits where its foundation fits: a sys value, a value of a component, and a sum with an icon', (t) => {
  for (const [from, to] of [
    ['gap: "{base.space.px-15}"', 'gap: "{sys.space.field-interior}"'],
    ['min-height: "{base.size.px-36}"', 'min-height: "calc({base.size.px-36} + {base.space.px-2} * 2)"'],
    ['height: auto', 'height: auto\n      margin-left: "calc(-1 * ({base.size.px-16} + {sys.space.field-interior}))"'],
  ]) assert.deepEqual(after(t, `${answer}.yaml`, from, to), []);
});

test('a value of a component with a value of its own, or with another type than its foundation, is refused', (t) => {
  for (const [value, message] of [
    [{ t: 'dimension', v: { value: 13, unit: 'px' } }, 'has a value of its own and no foundation, and font-size takes the size of text (base.type.size)'],
    [{ t: 'dimension', v: 'calc({base.type.size.px-13} + {base.radius.md})' }, 'has a value of its own and no foundation, and font-size takes the size of text (base.type.size)'],
    [{ t: 'number', v: '{base.type.size.px-13}' }, 'is a number in the catalog, and base.type.size.px-13, which it stands for, is a dimension'],
  ]) {
    const own = { ...catalog, values: new Map(catalog.values).set('controls.shared.own', { ...value, s: null }) };
    const directory = folder(t);
    writeFileSync(path.join(directory, `${answer}.yaml`), source.replace(WORDS, '"{controls.shared.own}"'));
    assert.deepEqual(loadRecipes(directory, { catalog: own }).problems.map((problem) => problem.message), [`${answer}: font-size: controls.shared.own ${message}`]);
  }
});

test('a use on the list of allowed exceptions passes, and only that card, property and value', (t) => {
  const row = `  - card: controls.shared.button
    property: height
    link: overlays.shared.alert.hint-size
`;
  const found = (to) => after(t, 'allowed.yaml', row, row.replace(...to)).join('\n');
  const refusal = /controls\.shared\.button: height: overlays\.shared\.alert\.hint-size is base\.type\.size\.px-11, made for the size of text/;
  for (const to of [['shared.button', 'shared.input'], ['height', 'min-height'], ['hint-size', 'body-size']]) assert.match(found(to), refusal);
  assert.match(found([/ {4}property: height\n/, '']), /each use outside its scope needs a card, a property, a link and a reason/);
});

test('each value on the list of values written by hand has a card, a line and a reason', (t) => {
  const row = 'written-by-hand:\n  - card: controls.shared.button\n    reason: because\n';
  assert.deepEqual(after(t, 'allowed.yaml', 'written-by-hand: []\n', row), ['allowed.yaml: each value written by hand needs a card, a line and a reason']);
});

test('a card can link the time and the curve of a motion', (t) => {
  const motion = 'height: auto\n      transition-duration: "{base.motion.duration.ms-120}"\n      transition-timing-function: "{base.motion.easing.curve-0-0-0-58-1}"';
  assert.deepEqual(after(t, `${answer}.yaml`, 'height: auto', motion), []);
});

test('the scopes name CSS properties, each once, and groups that the catalog has with words for the messages', () => {
  const { context } = read(path.join(root, 'recipes'));
  const { made, takes } = context.scopes;
  const { scopes, functions } = parseYaml(readFileSync(path.join(root, 'recipes/scopes.yaml'), 'utf8')).data;
  const properties = scopes.flatMap((row) => row.properties);
  assert.deepEqual(properties.filter((name, at) => !context.css.has(name) || properties.indexOf(name) !== at), []);
  assert.deepEqual([...takes.values()].flat().filter((group) => !(group in functions || (made.has(group) && context.groups.has(group)))), []);
  const without = [...catalog.values.keys()].filter((name) => name.startsWith('base.') && ![...made.keys()].some((group) => name.startsWith(`${group}.`)));
  assert.deepEqual(without, []);
});
