// A CSS field of a recipe holds one link, one shape block, or one entry of the word list of that field.
// Everything else is typed by hand, and it is named with its file and its line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadCatalog } from '../atelier-engine/lib/recipe.mjs';
import { formatFindings } from './helpers/format-findings.mjs';
import { typedValues } from '../atelier-engine/lib/typed-values.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const command = path.join(root, 'scripts/check-typed-values.mjs');
const catalog = loadCatalog(path.join(root, 'token_catalog'));

// The list of the tests. The list of the repository changes without a change of the checker, so no test leans on it.
const WORDS = `words:
  display: [flex]
  position: [relative]
  border: [none]
  flex-shrink: ["0"]
  content: ['""']
  transition: [undecided]
layout-numbers-not-ruled:
  width: ["100%"]
`;

// A recipes folder with that list, the CSS names and shapes of the repository, and only the files of the test.
function folder(t, files) {
  const top = mkdtempSync(path.join(tmpdir(), 'typed-values-'));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const directory = path.join(top, 'recipes');
  mkdirSync(directory);
  symlinkSync(path.join(root, 'token_catalog'), path.join(top, 'token_catalog'));
  for (const name of ['css-properties.yaml', 'shapes.yaml']) {
    copyFileSync(path.join(root, 'recipes', name), path.join(directory, name));
  }
  writeFileSync(path.join(directory, 'field-words.yaml'), WORDS);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(directory, name), text);
  return directory;
}
const found = (directory) => typedValues(directory, { catalog });
// The line of each problem, found by the mark `# n` in the text of the file.
const marked = (text) => text.split('\n').flatMap((line, at) => (line.includes('# n') ? [at + 1] : []));
const lines = (problems) => problems.map(({ line }) => line).sort((a, b) => a - b);
function names(t, file, text) {
  const problems = found(folder(t, { [file]: text }));
  assert.deepEqual(lines(problems), marked(text), problems.map(({ line, message }) => `${line}: ${message}`).join('\n'));
  for (const problem of problems) assert.equal(problem.file, file);
  return problems;
}

const card = (anatomy, more = '') => `id: controls.shared.x
fixed:
  anatomy:
    root:
${anatomy}
${more}`;

test('a link, a shape block, a word of the field and undecided in a motion field pass', (t) => {
  names(t, 'controls.shared.x.yaml', card(`      display: flex
      flex-shrink: 0
      content: '""'
      min-width: "{base.size.px-36}"
      width: 100%
      transition: undecided
      padding:
        shape: sides-2
        block: "{base.space.px-8}"
        inline: "{base.space.px-15}"`));
});

test('every typed value of a file is named at its line, not only the first', (t) => {
  names(t, 'controls.shared.x.yaml', card(`      min-height: 36px          # n
      background-color: "#101418"          # n
      display: FLEX             # n
      font-size: none           # n
      margin: "0"               # n
      opacity: 1                # n
      flex-shrink: 0.0          # n
      top: 50%                  # n
      border: "{base.border.px-1} solid transparent"          # n
      width: "{base.size.px-16}px"          # n
      height: >-                # n
        {base.size.px-16} {base.size.px-16}
      gap: [8px]                # n`));
});

test('the text is read as typed: a string that is what a shape writes is named', (t) => {
  names(t, 'controls.shared.x.yaml', card(
    '      border: "{base.border.px-1} solid color-mix(in srgb, {primitives.shared.cloud.body} {primitives.shared.cloud.body-alpha}, transparent)"          # n',
  ));
});

test('a wrong shape block is named at the line of the wrong slot', (t) => {
  names(t, 'controls.shared.x.yaml', card(`      padding:
        shape: sides-2
        block: 8px              # n
        inline: 9px             # n
      margin:                   # n
        shape: sides-2
        block: "{base.space.px-8}"
      border:
        shape: border-glow      # n
        width: "{base.border.px-1}"
      outline:                  # n
        width: "{base.border.px-1}"`));
});

test('states, rules and the space around the card hold CSS fields', (t) => {
  names(t, 'controls.shared.x.yaml', card('      display: flex', `  states:
    default: { layerStyle: a, color: red }          # n
    hover: { layerStyle: a }
  rules:
    - id: narrow
      when: { container: { max: 384px } }          # n
      root: { padding-left: "{base.space.px-8}" }
    - id: roomy
      when: { container: { min: "{base.size.px-780}" } }
      root: { width: 15px }          # n
`));
  names(t, 'controls.shared.x.yaml', card('      display: flex', `  states:
    tonal:
      default: { layerStyle: a, opacity: 0.8 }          # n
      precedence: [default]
`));
});

test('a look, a piece with its blocks and the defaults hold CSS fields', (t) => {
  names(t, 'layerStyles.yaml', `one:
  color: "#101418"          # n
two:
  opacity: 0.9          # n
  platform: mobile          # n
`);
  names(t, 'primitives.shared.x.yaml', `id: primitives.shared.x
styles:
  position: relative
  platform: mobile          # n
  "::before":
    inset: 1px 0          # n
  "@media (prefers-reduced-transparency: reduce)":
    filter: blur(6px)          # n
`);
  names(t, 'defaults.yaml', `text: { line-height: 1.5 }          # n
surface: { border: none }
spacing: { padding: 4px }          # n
added:
  platform: mobile
  height: 44px          # n
  pressed: { platform: mobile }          # n
behavior:
  cursor: pointer on anything you can press
rules:
  - { id: phone, when: { platform: mobile }, text: { font-size: 16px } }          # n
  - { id: phone-added, when: { platform: mobile }, added: { height: 48px } }          # n
  - { id: phone-mark, when: { platform: mobile }, added: { platform: mobile } }          # n
`);
});

test('a typed number in any group of the real defaults is named with its file and line, for one platform too', (t) => {
  const text = readFileSync(path.join(root, 'recipes/defaults.yaml'), 'utf8');
  const real = folder(t, { 'defaults.yaml': text });
  copyFileSync(path.join(root, 'recipes/field-words.yaml'), path.join(real, 'field-words.yaml'));
  assert.deepEqual(found(real), []);
  // Every heading but these four holds CSS fields.
  const groups = [...text.matchAll(/^([\w-]+):/gm)].map(([, name]) => name).filter((name) => !['states', 'behavior', 'rules', 'motion'].includes(name));
  assert.deepEqual(groups, ['text', 'surface', 'spacing', 'shell', 'filling', 'floating', 'press', 'press-looks']);
  // No group has a min-width of its own.
  const typed = (what, changed) => {
    assert.notEqual(changed, text);
    writeFileSync(path.join(real, 'defaults.yaml'), changed);
    assert.deepEqual(found(real).map(({ file, line }) => [file, line]), marked(changed).map((line) => ['defaults.yaml', line]), what);
  };
  for (const group of groups) {
    typed(group, text.replace(new RegExp(`^${group}:.*\\n`, 'm'), (line) => `${line}  min-width: 7px          # n\n`));
    typed(`${group} in a rule`, text.replace(/^rules:.*\n/m, (line) => `${line}  - { id: zz, when: { platform: mobile }, ${group}: { min-width: 7px } }          # n\n`));
  }
  // In a look of a state too.
  typed('a look of a state', text.replace(/^press-looks:.*\n/m, (line) => `${line}  zz: { min-width: 7px }          # n\n`));
});

test('what is not a CSS field is left alone', (t) => {
  names(t, 'controls.shared.x.yaml', `id: controls.shared.x
description: One of 4 answers, 36px high.
slots:
  content: { part: content, accepts: [text], min: 1, max: 1 }
props:
  shape: { enum: [round, square], default: round }
examples:
  default: { content: A short text }
fixed:
  anatomy:
    root: { contains: [content, mark] }
    content: {}
    mark: { component: primitives.shared.icon, props: { size: 12 }, when: { selected: true } }
  behavior:
    activate: Shows after 200ms.
  accessibility: { role: button, aria-level: 2 }
`);
});

test('a typed value in needs-from-host is named, and a sentence with links is not', (t) => {
  names(t, 'controls.shared.x.yaml', card('      display: flex', `  needs-from-host:
    text-size: 14px          # n
    count-of-columns: 3          # n
    place: "{base.space.px-10} above the message box, at most {base.size.px-780}"
`));
});

test('a checkout with no token catalog is refused', (t) => {
  const directory = folder(t, {});
  rmSync(path.join(path.dirname(directory), 'token_catalog'));
  assert.ok(typedValues(directory).some(({ file }) => file === 'token_catalog'));
});

test('a folder with no word list is refused', (t) => {
  const directory = folder(t, {});
  rmSync(path.join(directory, 'field-words.yaml'));
  assert.deepEqual(found(directory).map(({ file }) => file), ['field-words.yaml']);
});

test('the repository recipes hold no typed value', () => {
  assert.deepEqual(found(path.join(root, 'recipes')), []);
});

test('the command prints file, line and message, and fails on a typed value', (t) => {
  const directory = folder(t, { 'controls.shared.x.yaml': card('      min-height: 36px') });
  const run = (candidate) => spawnSync(process.execPath, [command, '--candidate', candidate], { encoding: 'utf8' });
  const bad = run(path.dirname(directory));
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, /^recipes\/controls\.shared\.x\.yaml:5: fixed > anatomy > root > min-height: 36px is typed by hand/m);
  writeFileSync(path.join(directory, 'controls.shared.x.yaml'), card('      display: flex'));
  assert.equal(run(path.dirname(directory)).status, 0);
});

// ---------------------------------------------------------------- the word list is data

test('another word list changes what passes, with no change of code', (t) => {
  const text = card(`      text-align: center
      display: table
      position: relative`);
  const directory = folder(t, {
    'controls.shared.x.yaml': text, 'field-words.yaml': 'words:\n  text-align: [left, center]\n  display: [flex]\n  position: [relative]\n',
  });
  const own = path.join(path.dirname(directory), 'own-words.yaml');
  writeFileSync(own, 'words:\n  text-align: [left]\n  display: [table]\n  position: [relative]\n');
  const at = (wanted) => text.split('\n').findIndex((line) => line.includes(wanted)) + 1;
  assert.deepEqual(lines(found(directory)), [at('display: table')]);
  assert.deepEqual(lines(typedValues(directory, { catalog, words: own })), [at('text-align: center')]);
  const run = spawnSync(process.execPath, [command, '--candidate', path.dirname(directory), '--words', own], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /text-align: center is typed by hand/);
  assert.doesNotMatch(run.stderr, /display: table/);
});

test('another shapes file is the one that a block is judged by', (t) => {
  const directory = folder(t, { 'controls.shared.x.yaml': card(`      padding:
        shape: two-spaces
        block: "{base.space.px-8}"`) });
  const own = path.join(path.dirname(directory), 'own-shapes.yaml');
  writeFileSync(own, 'ceiling: 1\nshapes:\n  two-spaces: { made-for: a test, text: "{block} {block}", slots: { block: [base.space] }, fields: [padding] }\n');
  assert.equal(found(directory).length, 1);
  assert.deepEqual(typedValues(directory, { catalog, shapes: own }), []);
  const run = spawnSync(process.execPath, [command, '--candidate', path.dirname(directory), '--shapes', own], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

// ---------------------------------------------------------------- the card reader

function copyOfRecipes(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'typed-values-reader-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(path.join(root, 'recipes'), directory, { recursive: true });
  return directory;
}
const read = (directory) => formatFindings(directory, catalog);

test('the format check does not read the word list as a recipe', () => {
  assert.deepEqual(read(path.join(root, 'recipes')), []);
});

test('the format check names each wrong slot with its line, and reads the rest of the file', (t) => {
  const directory = copyOfRecipes(t);
  const file = 'controls.shared.button.yaml';
  const text = readFileSync(path.join(directory, file), 'utf8')
    .replace('padding: { shape: sides-2, block: "{base.space.px-8}", inline: "{base.space.px-16}" }', 'padding: { shape: sides-2, block: "{base.space.px-8}", inline: 16px }')
    .replace('        block: "{base.space.px-8}"\n        inline: "{base.space.px-15}"', '        block: 8px\n        inline: "{base.space.px-15}"')
    .replace('display: inline-flex', 'colr: inline-flex');
  writeFileSync(path.join(directory, file), text);
  const at = (wanted) => text.split('\n').findIndex((line) => line.includes(wanted)) + 1;
  const problems = read(directory);
  assert.deepEqual(problems.map(({ line }) => line).sort((a, b) => a - b), [at('colr: inline-flex'), at('block: 8px'), at('inline: 16px')]);
  assert.equal(problems.find(({ line }) => line === at('colr: inline-flex')).message, '"colr" is not a CSS name. Did you mean color? Use a CSS name, or take the line out.');
});

test('the same wrong block in two rules of one card is two problems', (t) => {
  const directory = copyOfRecipes(t);
  const file = 'controls.shared.button.yaml';
  const good = 'padding: { shape: sides-2, block: "{base.space.px-8}", inline: "{base.space.px-16}" }';
  const bad = 'padding: { shape: sides-2, block: "{base.space.px-8}", inline: 16px }';
  const source = readFileSync(path.join(directory, file), 'utf8');
  assert.ok(source.includes(good));
  // The second rule has the id of the first, so that the two messages are the same words.
  const rule = `    - { id: twice, when: { size: md }, root: { ${bad} } }\n`;
  writeFileSync(path.join(directory, file), source.replace('  rules:\n', `  rules:\n${rule}${rule}`));
  const problems = read(directory).filter(({ message }) => message.includes('typed by hand'));
  assert.equal(problems.length, 2, JSON.stringify(problems));
  assert.equal(problems[0].message, problems[1].message);
  assert.notEqual(problems[0].line, problems[1].line);
});

const shapeFaults = [
  ['a size', '"{block} 17px"', 'slots: { block: [base.space] }'],
  ['a strength', '"color-mix(in srgb, {colour} 19%, transparent)"', 'slots: { colour: [base.color] }'],
  ['a colour name', '"color-mix(in srgb, {colour} {strength}, rebeccapurple)"', 'slots: { colour: [base.color], strength: [base.opacity] }'],
  ['a hex colour', '"color-mix(in srgb, {colour} {strength}, #101418)"', 'slots: { colour: [base.color], strength: [base.opacity] }'],
  ['a colour function', '"{width} solid rgb(1, 1, 1)"', 'slots: { width: [base.border] }'],
  ['a time', '"blur({blur}) 150ms"', 'slots: { blur: [base.blur] }'],
  ['a shape as the kind of a slot', '"{width} solid {paint}"', 'slots: { width: [base.border], paint: [tint] }'],
];
for (const [what, text, slots] of shapeFaults) {
  test(`the shapes file refuses ${what}`, (t) => {
    const directory = copyOfRecipes(t);
    const file = path.join(directory, 'shapes.yaml');
    writeFileSync(file, `${readFileSync(file, 'utf8')}  wrong-one: { made-for: a test, text: ${text}, ${slots}, fields: [color] }\n`);
    const problems = read(directory).filter((problem) => problem.file === 'shapes.yaml');
    assert.ok(problems.some(({ message }) => message.startsWith('wrong-one: ') && !message.includes('no recipe uses')), JSON.stringify(problems));
  });
}

test('a block with no shape in a CSS field is refused', (t) => {
  const directory = copyOfRecipes(t);
  appendFileSync(path.join(directory, 'layerStyles.yaml'),
    'one:\n  color: \'{sys.color.ready}\'\n  padding: { block: "{base.space.px-8}", inline: "{base.radius.px-10}" }\n');
  const messages = read(directory).map(({ message }) => message);
  assert.ok(messages.some((message) => message.startsWith('one > padding is a map, and another kind belongs here.')), JSON.stringify(messages));
});

test('a typed value under a name that is no CSS name does not pass', (t) => {
  // The card reader does not look at the names in the state of a card, so nothing else would see these.
  names(t, 'controls.shared.x.yaml', card('      display: flex', `  states:
    default: { layerStyle: a, colr: 13px }          # n
    hover: { layerStyle: a, --gap: "{base.space.px-8}" }
`));
});
