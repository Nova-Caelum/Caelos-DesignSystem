// Three proofs that the format check is a unit of its own: it works with the old card script deleted, its imports go one
// way, and its lists are data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { checkFormat, findingLine } from '../atelier-engine/card-format/index.mjs';
import { loadCatalog } from '../atelier-engine/lib/recipe-data.mjs';
import { cleanEnv, run } from './helpers/clone.mjs';

const root = path.join(import.meta.dirname, '..');
const card = 'recipes/controls.shared.button-answer.yaml';

function temporary(t, name) {
  const directory = mkdtempSync(path.join(tmpdir(), name));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function change(file, from, to) {
  const text = readFileSync(file, 'utf8');
  assert.ok(typeof from === 'string' ? text.includes(from) : from.test(text), `${file} holds ${from}`);
  writeFileSync(file, text.replace(from, to));
}

// ---------------------------------------------------------------- the old script deleted

test('with scripts/check-recipes.mjs deleted, both card checks give the same output and exit code', (t) => {
  const copy = temporary(t, 'card-format-alone-');
  cpSync(root, copy, { recursive: true, filter: (source) => !['node_modules', '.git'].includes(path.basename(source)) });
  const modules = [path.join(root, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
  symlinkSync(modules, path.join(copy, 'node_modules'), 'dir');
  const git = (...args) => run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null',
    '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], copy);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const file = (name) => path.join(copy, name);
  const originals = Object.fromEntries([card, 'recipes/allowed.yaml'].map((name) => [name, readFileSync(file(name), 'utf8')]));
  const states = {
    'the real folder': () => {},
    'a card with a fault of the format': () => change(file(card), /^tier: 2$/m, 'tier: 2\ncolour: red'),
    'a card with a typed value': () => change(file(card), 'gap: "{base.space.px-15}"', 'gap: 7px'),
    'a list that grew since the base': () => change(file('recipes/allowed.yaml'), /^owed:$/m,
      'owed:\n  - card: controls.shared.button\n    link: overlays.shared.alert.icon-gap\n    reason: added by the test'),
  };
  const outputs = () => Object.fromEntries(Object.entries(states).flatMap(([name, make]) => {
    for (const [original, text] of Object.entries(originals)) writeFileSync(file(original), text);
    make();
    return ['check-recipe-cards.mjs', 'check-typed-values.mjs'].flatMap((script) => [[], ['--base', 'HEAD', '--git-root', copy]].map((more) => {
      const result = spawnSync(process.execPath, [file(`scripts/${script}`), '--candidate', copy, ...more],
        { cwd: copy, env: cleanEnv, encoding: 'utf8' });
      return [`${name}: ${script} ${more[0] ?? ''}`, { status: result.status, stdout: result.stdout, stderr: result.stderr }];
    }));
  }));

  const before = outputs();
  // Each check is red on its own bad card, so that the comparison is of a real answer.
  assert.equal(before['the real folder: check-recipe-cards.mjs --base'].status, 0, before['the real folder: check-recipe-cards.mjs --base'].stderr);
  assert.equal(before['the real folder: check-typed-values.mjs --base'].status, 0);
  for (const name of ['a card with a fault of the format: check-recipe-cards.mjs', 'a card with a typed value: check-typed-values.mjs',
    'a list that grew since the base: check-recipe-cards.mjs']) assert.equal(before[`${name} --base`].status, 1, name);
  rmSync(file('scripts/check-recipes.mjs'));
  assert.deepEqual(outputs(), before);
});

// ---------------------------------------------------------------- the imports

const IMPORT = /(?:^\s*(?:import|export)\b[^'";]*?from\s*|^\s*import\s*|\bimport\(\s*)['"](\.[^'"]+)['"]/gm;
const modulesOf = (folder) => readdirSync(path.join(root, folder)).filter((name) => name.endsWith('.mjs')).map((name) => `${folder}/${name}`);
const importsOf = (file) => [...readFileSync(path.join(root, file), 'utf8').matchAll(IMPORT)]
  .map(([, specifier]) => path.join(path.dirname(file), specifier));
function reached(files) {
  const seen = new Set(files);
  for (const file of seen) for (const next of importsOf(file)) seen.add(next);
  return [...seen];
}

test('the format check and the value checker never reach scripts/, and the reader never reaches the format check', () => {
  const unit = reached([...modulesOf('atelier-engine/card-format'), 'atelier-engine/lib/typed-values.mjs']);
  assert.ok(unit.includes('atelier-engine/lib/recipe-data.mjs'), 'the imports are read');
  assert.deepEqual(unit.filter((file) => file.startsWith('scripts/')), []);
  assert.deepEqual(reached(['atelier-engine/lib/recipe.mjs']).filter((file) => file.startsWith('atelier-engine/card-format/')), []);
});

test('no file of atelier-engine/lib/ imports from scripts/, but the three that did before', () => {
  const offenders = modulesOf('atelier-engine/lib').filter((file) => importsOf(file).some((next) => next.startsWith('scripts/')));
  assert.deepEqual(offenders.map((file) => path.basename(file)).sort(), ['craft-anchors.mjs', 'openeasel-lint.mjs', 'try.mjs']);
});

// ---------------------------------------------------------------- the lists are data

const catalog = loadCatalog(path.join(root, 'token_catalog'));

// What the format check finds in a copy of the recipes folder after the changes [file, from, to].
function found(t, ...changes) {
  const directory = temporary(t, 'card-format-lists-');
  cpSync(path.join(root, 'recipes'), directory, { recursive: true });
  for (const [name, from, to] of changes) change(path.join(directory, name), from, to);
  return checkFormat(directory, { catalog }).map(findingLine);
}

const YAML = 'controls.shared.button-answer.yaml';
const ROOT = '      gap: "{base.space.px-15}"';
const inRoot = (line) => [YAML, ROOT, `${ROOT}\n      ${line}`];
const shape = (name) => `  ${name}:\n    made-for: a test\n    text: "max({first}, {second})"\n    slots: { first: [base.space], second: [base.space] }\n    fields: [margin]\n`;

// For each list: the change that takes an entry out and turns the good folder red, a bad card (one change or two), and
// the entry that turns that card green.
for (const [list, out, bad, entry] of [
  ['words.yaml', ['words.yaml', /^  checkmark: .*\n/m, ''],
    [[YAML, 'contains: [label, checkmark]', 'contains: [label, checkmark, gizmo]'], [YAML, '    label: {}', '    gizmo: {}\n    label: {}']],
    ['words.yaml', /^words:$/m, 'words:\n  gizmo: { where: "part", source: "a test", status: "standard" }']],
  ['css-properties.yaml', ['css-properties.yaml', /^  - display\n/m, ''], [inRoot('roundness: none')],
    ['css-properties.yaml', /^properties:$/m, 'properties:\n  - roundness']],
  ['aria-names.yaml', ['aria-names.yaml', /^  - menu\n/m, ''], [['overlays.shared.flow-item-menu.yaml', 'role: menu,', 'role: dropdown,']],
    ['aria-names.yaml', /^roles:$/m, 'roles:\n  - dropdown']],
  ['scopes.yaml', ['scopes.yaml', /^.*properties: \[font-size\].*\n/m, ''], [inRoot('rotate: "{base.angle.degrees-100}"')],
    ['scopes.yaml', /^scopes:$/m, 'scopes:\n  - { properties: [rotate], takes: [base.angle] }']],
  ['shapes.yaml', ['shapes.yaml', /^  sides-2:\n/m, '  sides-two:\n'],
    [inRoot('margin: { shape: pair, first: "{base.space.px-8}", second: "{base.space.px-8}" }')],
    ['shapes.yaml', /^shapes:\n/m, `shapes:\n${shape('pair')}`]],
]) {
  test(`${list}: an entry taken out turns a good card red, an entry put in turns a bad card green`, (t) => {
    assert.deepEqual(found(t), []);
    assert.notDeepEqual(found(t, out), []);
    assert.notDeepEqual(found(t, ...bad), []);
    assert.deepEqual(found(t, ...bad, entry), []);
  });
}
