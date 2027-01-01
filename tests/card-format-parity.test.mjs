// The 80 cases that were recorded against the old card check, judged by the format check. Each case goes into the frozen
// folder as a file, and the verdict is the one recorded. The frozen folder is older than two lists of the format, so it
// gives two findings by itself: "accepted" means those two only, and "refused" means one or more besides them.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { checkFormat, findingLine } from '../atelier-engine/card-format/index.mjs';

// `require` finds the package from a copy of the staged files too; `import` does not.
const { parse, parseDocument, stringify } = createRequire(import.meta.url)('yaml');
const fixtures = path.join(import.meta.dirname, 'fixtures/recipes');
const json = (file) => JSON.parse(readFileSync(path.join(fixtures, file), 'utf8'));
const parity = json('parity.json.fixture');
const snapshot = json('catalog.json.fixture');
const catalog = { values: new Map(snapshot.values), groups: new Set(snapshot.groups), glyphs: new Set(snapshot.glyphs) };
const LOOKS = 'primitives.shared.layerStyles.';
const OF_THE_FOLDER = ['field-words.yaml', 'shapes.yaml'];

// It is older than the words `free-content` and `shape` in words.yaml too, which the format check now asks for.
function withWords(directory) {
  const file = path.join(directory, 'words.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/^words:\n/m, '$&  free-content: { where: "slots", source: "none", status: "ours" }\n  shape: { where: "a shape block", source: "none", status: "ours" }\n'));
}

// The folder is also older than the platform of a group in the defaults, so each group gets one, here and in pieces.yaml.
function withPlatforms(directory) {
  const edit = (name, how) => writeFileSync(path.join(directory, name), how(readFileSync(path.join(directory, name), 'utf8')));
  edit('defaults.yaml', (text) => text.replace(/^(?:text|surface|spacing):.*\n/gm, '$&  platform: shared\n'));
  edit('pieces.yaml', (text) => text.replace('  defaults:\n', '$&    - "text > platform"\n    - "surface > platform"\n    - "spacing > platform"\n'));
}

// What the format check finds after `change(directory)`, without the two findings of the folder itself.
function judged(t, change, values = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'card-format-parity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(fixtures, 'frozen'), directory, { recursive: true });
  change(directory);
  withPlatforms(directory);
  withWords(directory);
  return checkFormat(directory, { catalog: { ...catalog, values: new Map([...catalog.values, ...Object.entries(values)]) } })
    .filter(({ rule, file }) => !(rule === 'file-missing' && OF_THE_FOLDER.includes(file))).map(findingLine);
}
const verdict = (found, messages) => (messages.length ? assert.ok(found.length, `passes, and was refused with: ${messages.join(' / ')}`)
  : assert.deepEqual(found, []));
const card = (directory, value) => writeFileSync(path.join(directory, `${value.id}.yaml`), stringify(value));

test('the fixture holds the 80 cases', () => {
  assert.equal(Object.values(parity).reduce((sum, cases) => sum + cases.length, 0), 80);
});

for (const { card: short, messages } of parity.accepted) {
  test(`parity, accepted card: ${short}`, (t) => verdict(judged(t, () => {}), messages));
}

for (const { name, card: value, messages } of parity.wrong) {
  test(`parity, wrong card: ${name}`, (t) => verdict(judged(t, (directory) => card(directory, value)), messages));
}

// A piece of a case takes the place of the piece of the folder that has its id.
function piece(directory, id, value) {
  const inFolder = (name) => path.join(directory, name);
  if (id.startsWith(LOOKS)) {
    const looks = parseDocument(readFileSync(inFolder('layerStyles.yaml'), 'utf8'));
    looks.set(id.slice(LOOKS.length), looks.createNode(value.look));
    writeFileSync(inFolder('layerStyles.yaml'), String(looks));
    return;
  }
  if (id === 'defaults') { writeFileSync(inFolder('defaults.yaml'), `# Daniel changes this list.\n${stringify(value)}`); return; }
  const file = readdirSync(directory).find((name) => name.endsWith('.yaml') && parse(readFileSync(inFolder(name), 'utf8'))?.id === id);
  writeFileSync(inFolder(file ?? `${id}.yaml`), stringify({ id, ...value }));
}
const change = (pieces) => (directory) => {
  for (const [id, value] of Object.entries(pieces)) piece(directory, id, value);
};

// The format check asks which catalog values no card uses only when no recipe and no shapes.yaml has a fault. The frozen
// folder has no shapes.yaml, so this one case passes there. With a shapes.yaml that holds no shape it is refused.
const UNUSED = 'a new catalog value nobody put on the card';

for (const { name, pieces, values, messages } of parity.links) {
  if (name === UNUSED) {
    test(`parity, broken link: ${name}`, (t) => {
      assert.deepEqual(judged(t, change(pieces), values), []);
      const shapes = judged(t, (directory) => writeFileSync(path.join(directory, 'shapes.yaml'), '# Daniel changes this list.\nceiling: 0\nshapes: {}\n'), values);
      assert.ok(shapes.some((line) => line.includes('no card uses the catalog value spread.')), shapes.join('\n'));
    });
  } else test(`parity, broken link: ${name}`, (t) => verdict(judged(t, change(pieces), values), messages));
}

for (const { card: short, yaml, messages } of parity.fit) {
  test(`parity, a very different component: ${short}`, (t) => verdict(judged(t, (directory) => card(directory, parse(yaml))), messages));
}
