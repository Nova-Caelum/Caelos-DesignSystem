// Daniel's rulings of 2026-12-29 on the recipe format (recipes/README.md):
// `undecided` is for motion only; `platform` does not take it; each shape names the fields that take it;
// the text of a shape holds no var(); and each refusal names a line where there is one.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadCatalog, parseYaml } from '../atelier-engine/lib/recipe.mjs';
import { formatFindings } from './helpers/format-findings.mjs';
import { typedValues } from '../atelier-engine/lib/typed-values.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const catalog = loadCatalog(path.join(root, 'token_catalog'));
const real = (name) => readFileSync(path.join(root, 'recipes', name), 'utf8');
const cssNames = parseYaml(real('css-properties.yaml')).data.properties;
const MOTION = /^(transition|animation)/;

// The recipes folder of the repository with its own rules, and the files of the test.
function folder(t, files) {
  const top = mkdtempSync(path.join(tmpdir(), 'recipe-rulings-'));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const directory = path.join(top, 'recipes');
  mkdirSync(directory);
  symlinkSync(path.join(root, 'token_catalog'), path.join(top, 'token_catalog'));
  for (const name of ['css-properties.yaml', 'shapes.yaml', 'field-words.yaml', 'scopes.yaml']) {
    copyFileSync(path.join(root, 'recipes', name), path.join(directory, name));
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(directory, name), text);
  return directory;
}
const typed = (directory) => typedValues(directory, { catalog });
const read = (directory) => formatFindings(directory, catalog);
const marked = (text) => text.split('\n').flatMap((line, at) => (line.includes('# n') ? [at + 1] : []));
const lineOf = (text, anchor) => text.slice(0, text.indexOf(anchor) + anchor.length).split('\n').length;
const show = (problems) => problems.map(({ file, line, message }) => `${file}:${line}: ${message}`).join('\n');

const card = (anatomy, more = '') => `id: controls.shared.x
fixed:
  anatomy:
    root:
${anatomy}
${more}`;

// ---------------------------------------------------------------- undecided is for motion only

test('undecided passes in a field whose name starts with transition or animation', (t) => {
  const fields = cssNames.filter((name) => MOTION.test(name));
  assert.ok(fields.includes('transition') && fields.includes('animation-delay'), fields.join());
  assert.deepEqual(typed(folder(t, { 'controls.shared.x.yaml': card(fields.map((name) => `      ${name}: undecided`).join('\n')) })), []);
});

test('undecided is refused in every other field, at its line', (t) => {
  const text = card(`      box-shadow: undecided          # n
      color: undecided          # n
      padding: undecided          # n
      width: undecided          # n`, `  states:
    default: { layerStyle: a }
    hover: { layerStyle: a, opacity: undecided }          # n
  rules:
    - id: picked
      when: { container: { max: undecided } }          # n
      root: { font-size: undecided }          # n
`);
  const problems = typed(folder(t, { 'controls.shared.x.yaml': text }));
  assert.deepEqual(problems.map(({ line }) => line), marked(text), show(problems));
  for (const { message } of problems) assert.match(message, /undecided is typed by hand/);
});

test('the words of each motion field hold undecided, and the words of no other field do', () => {
  const { words } = parseYaml(real('field-words.yaml')).data;
  const holders = Object.keys(words).filter((field) => words[field].includes('undecided'));
  assert.deepEqual(holders.sort(), cssNames.filter((name) => MOTION.test(name)).sort());
});

test('undecided is refused in a slot of a shape, also in a motion shape block', (t) => {
  const text = card(`      padding:
        shape: sides-2
        block: undecided          # n
        inline: "{base.space.px-15}"`);
  const problems = typed(folder(t, { 'controls.shared.x.yaml': text }));
  assert.deepEqual(problems.map(({ line }) => line), marked(text), show(problems));
});

test('a wrong shape block is refused one time: the reader makes no second refusal of undecided', (t) => {
  const directory = folder(t, { 'controls.shared.x.yaml': card('      padding: { shape: nothing }') });
  assert.equal(typed(directory).length, 1, show(typed(directory)));
  assert.deepEqual(read(directory).filter(({ message }) => message.includes('undecided')), []);
});

// ---------------------------------------------------------------- platform

test('platform does not take undecided, and the refusal says to ask Daniel', (t) => {
  const text = real('controls.shared.button-answer.yaml').replace(/^platform: \w+/m, 'platform: undecided');
  assert.match(text, /^platform: undecided/m);
  const found = read(folder(t, { 'controls.shared.button-answer.yaml': text })).filter(({ message }) => message.includes('is not a platform'));
  assert.equal(found.length, 1, show(found));
  assert.equal(found[0].line, lineOf(text, 'platform: undecided'));
  assert.ok(found[0].message.endsWith('Write one of: mobile, desktop, shared. If you do not know which, ask Daniel.'), found[0].message);
});

// ---------------------------------------------------------------- the shapes that a field takes

const SIDES_4 = '{ shape: sides-4, top: "{base.space.px-8}", right: "{base.space.px-8}", bottom: "{base.space.px-8}", left: "{base.space.px-8}" }';

test('a shape in a field that is not on its list is refused by both checkers, at the line of the field', (t) => {
  const text = card(`      padding: ${SIDES_4}
      min-height: ${SIDES_4}          # n`);
  const directory = folder(t, { 'controls.shared.x.yaml': text });
  for (const problems of [typed(directory), read(directory).filter(({ message }) => message.includes('sides-4'))]) {
    assert.deepEqual(problems.map(({ line }) => line), marked(text), show(problems));
    assert.match(problems[0].message, /min-height does not take the shape sides-4\. (recipes\/shapes\.yaml gives it|The shape goes in): padding, margin, inset/);
  }
});

const shapesFile = (shape) => `ceiling: 30
shapes:
  test-shape:
    made-for: a test
${shape}
`;
const shapeProblems = (t, shape) => typed(folder(t, { 'shapes.yaml': shapesFile(shape) })).filter(({ file }) => file === 'shapes.yaml');

test('a shape with no list of fields, or with a name that is not CSS in it, is refused', (t) => {
  const rest = '    text: "calc({first} + {first})"\n    slots: { first: [base.space] }';
  for (const [fields, says] of [['', /does not list its fields/], ['\n    fields: []', /does not list its fields/],
    ['\n    fields: width', /does not list its fields/], ['\n    fields: [widht]', /widht, which is not a CSS name/]]) {
    const found = shapeProblems(t, rest + fields);
    assert.ok(found.some(({ message }) => says.test(message)), `${fields}: ${show(found)}`);
    assert.equal(found[0].line, 3);
  }
});

test('var() in the text of a shape is refused at its line, also with a fallback', (t) => {
  for (const formula of ['calc({first} + var(--gap))', '{first} var(--chat-gap)', 'max({first}, var(--min-gap, {first}))', '{first} VAR (--gap)']) {
    const found = shapeProblems(t, `    text: "${formula}"\n    slots: { first: [base.space] }\n    fields: [width]`);
    assert.ok(found.some(({ message, line }) => /^test-shape: var\(\) is typed in the text/.test(message) && line === 3), `${formula}: ${show(found)}`);
  }
});

// ---------------------------------------------------------------- line numbers

function repository(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'recipe-rulings-git-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const name of ['recipes', 'token_catalog']) cpSync(path.join(root, name), path.join(cwd, name), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const file = (name) => path.join(cwd, name);
  return {
    read: (name) => readFileSync(file(name), 'utf8'),
    write: (name, text) => writeFileSync(file(name), text),
    remove: (name) => rmSync(file(name)),
    run(script, ...more) {
      const result = spawnSync(process.execPath, [path.join(root, 'scripts', script), '--candidate', cwd, ...more], { encoding: 'utf8' });
      return `${result.stdout}${result.stderr}`.split('\n');
    },
    cards() { return this.run('check-recipe-cards.mjs', '--git-root', cwd, '--base', 'HEAD'); },
  };
}
const oneLine = (output, start, says) => assert.ok(output.some((line) => line.startsWith(start) && line.includes(says)),
  `no line "${start} ... ${says}":\n${output.join('\n')}`);

test('an entry added to a list of allowed.yaml is named at its line, the second time of a double too', (t) => {
  const repo = repository(t);
  const before = repo.read('recipes/allowed.yaml');
  const owed = '  - card: controls.shared.button\n    link: overlays.shared.alert.hint-size\n    reason: agreed\n';
  const added = '  - card: controls.shared.button\n    link: overlays.shared.alert.icon-gap\n    reason: added by the test\n';
  const text = before.replace(/^scopes:$/m, `${added}${owed}scopes:`);
  repo.write('recipes/allowed.yaml', text);
  const output = repo.cards();
  const line = (anchor) => text.slice(0, text.indexOf(anchor)).split('\n').length;
  oneLine(output, `recipes/allowed.yaml:${line(added)}: `, 'overlays.shared.alert.icon-gap was added to "owed"');
  oneLine(output, `recipes/allowed.yaml:${line(owed)}: `, 'overlays.shared.alert.hint-size was added to "owed"');
});

test('a list that is gone from allowed.yaml is named at line 1, and the message says so', (t) => {
  const repo = repository(t);
  repo.write('recipes/allowed.yaml', repo.read('recipes/allowed.yaml').replace(/^owed:$/m, 'owed-gone:'));
  oneLine(repo.cards(), 'recipes/allowed.yaml:1: ', 'the list "owed" is missing; restore it, empty when nothing is on it (no line of its own: line 1)');
});

test('a new word of our own is named at its line of words.yaml, also after an empty line', (t) => {
  const repo = repository(t);
  const before = repo.read('recipes/words.yaml').replace(/\n*$/, '\n');
  const text = `${before}\n  fanciness: { where: part, source: none, status: ours }\n`;
  repo.write('recipes/words.yaml', text);
  oneLine(repo.cards(), `recipes/words.yaml:${text.split('\n').length - 1}: `, '"fanciness" is a word of our own');
});

test('the value checker names the line of unreadable YAML, in a card and in the word list', (t) => {
  const repo = repository(t);
  repo.write('recipes/controls.shared.x.yaml', 'id: controls.shared.x\nfixed:\n  a: &one 1\n  b: *one\n');
  oneLine(repo.run('check-typed-values.mjs'), 'recipes/controls.shared.x.yaml:4: ', 'YAML aliases are not allowed');
  repo.write('recipes/field-words.yaml', 'words:\n  display: [flex]\n  display: [grid]\n');
  oneLine(repo.run('check-typed-values.mjs'), 'recipes/field-words.yaml:3: ', 'not readable YAML at line 3');
});

test('undecided is refused on each other line of a card, one time, and the refusal says to ask Daniel', (t) => {
  const repo = repository(t);
  const name = 'controls.shared.button-answer.yaml';
  const changes = [
    ['selected: { type: boolean, default: false }', 'selected: { type: boolean, default: undecided }'],
    ['accepts: [text], min: 1, max: 1', 'accepts: [text], min: 1, max: undecided'],
    ['label: {}', 'label: { textContent: undecided }'],
    ['  behavior:', '  needs-from-host:\n    place: undecided\n\n  behavior:'],
    ['      gap: "{base.space.px-15}"', '      gap: undecided'],
    ['        top: "{base.space.px-8}"', '        top: undecided'],
    ['      justify-content: space-between', '      justify-content: space-between\n      transition: undecided'],
  ];
  const text = changes.reduce((now, [from, to]) => {
    assert.ok(now.includes(from), from);
    return now.replace(from, to);
  }, repo.read(`recipes/${name}`));
  repo.write(`recipes/${name}`, text);
  const lines = text.split('\n').flatMap((line, at) => (/(default|max|textContent|place|gap|top): undecided/.test(line) ? [at + 1] : []));
  assert.equal(lines.length, 6);
  const output = repo.cards().filter((line) => /undecided|left open/.test(line));
  for (const line of lines) {
    const found = output.filter((said) => said.startsWith(`recipes/${name}:${line}: `));
    assert.equal(found.length, 1, `line ${line}:\n${output.join('\n')}`);
    assert.match(found[0], /[Aa]sk Daniel/);
  }
  assert.equal(output.length, lines.length, output.join('\n'));
});

test('undecided passes on the motion line of the defaults, and a wrong shape block makes no refusal of it', (t) => {
  const repo = repository(t);
  assert.match(repo.read('recipes/defaults.yaml'), /^motion: undecided/m);
  assert.deepEqual(repo.cards().filter((line) => /undecided|left open/.test(line)), []);
  const name = 'recipes/controls.shared.button-answer.yaml';
  repo.write(name, repo.read(name).replace('shape: border-clear', 'shape: nothing'));
  assert.deepEqual(repo.cards().filter((line) => /undecided|left open/.test(line)), []);
});

test('a missing list of CSS names is refused with its message and no crash', (t) => {
  const repo = repository(t);
  repo.remove('recipes/css-properties.yaml');
  const output = repo.cards().join('\n');
  assert.doesNotMatch(output, /ENOENT/);
  assert.match(output, /css-properties\.yaml.*missing/);
});
