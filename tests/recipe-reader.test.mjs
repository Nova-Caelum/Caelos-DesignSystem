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
