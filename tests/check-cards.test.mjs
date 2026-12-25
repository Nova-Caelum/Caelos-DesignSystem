import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-cards.mjs');
const card = 'recipes/controls.shared.button-answer.yaml';
const controls = 'token_catalog/02-controls.tokens.json';
const list = 'token_catalog/older-recipes.json';
const allowances = 'token_catalog/card-rules.exceptions.json';

function candidate(t, { before = () => {} } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'check-cards-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog', 'templates']) {
    cpSync(path.join(root, folder), path.join(cwd, folder), { recursive: true });
  }
  const file = (name) => path.join(cwd, name);
  const edit = (name, change) => {
    const data = JSON.parse(readFileSync(file(name), 'utf8'));
    change(data);
    writeFileSync(file(name), `${JSON.stringify(data, null, 2)}\n`);
  };
  const write = (name, text) => {
    mkdirSync(path.dirname(file(name)), { recursive: true });
    writeFileSync(file(name), text);
  };
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', ...args], { encoding: 'utf8' });
  const fixture = { cwd, file, edit, write, git };
  fixture.commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'base'); };
  fixture.run = () => {
    const result = spawnSync(process.execPath, [checker, '--candidate', cwd, '--git-root', cwd, '--base', 'HEAD'], { encoding: 'utf8' });
    return { status: result.status, text: `${result.stdout}${result.stderr}` };
  };
  git('init', '-q');
  before(fixture);
  fixture.commit();
  return fixture;
}

const appOf = (data, entry) => entry.split('.').reduce((node, key) => node[key], data).$extensions['app.caelos'];

function refused(fixture, ...expected) {
  const { status, text } = fixture.run();
  assert.equal(status, 1, text);
  for (const pattern of expected) assert.match(text, pattern);
  assert.match(text, /The rules are in recipes\/README\.md/);
  assert.match(text, /Older recipes left: \d+/);
}

function passes(fixture) {
  const { status, text } = fixture.run();
  assert.equal(status, 0, text);
  assert.match(text, /Older recipes left: \d+/);
}

test('the repository as it is passes, and says how many older recipes are left', (t) => {
  passes(candidate(t));
});

test('a wrong card is refused', (t) => {
  const fixture = candidate(t);
  appendFileSync(fixture.file(card), 'colour: red\n');
  refused(fixture, /recipes\/controls\.shared\.button-answer\.yaml: .*colour: not a word in our list/);
});

test('a card in JSON is refused', (t) => {
  const fixture = candidate(t);
  fixture.write('recipes/controls.shared.thing.json', '{"id":"controls.shared.thing"}\n');
  refused(fixture, /recipes\/controls\.shared\.thing\.json: not part of the recipe format/);
});

test('a new card with a new id is found and checked with no code change', (t) => {
  const fixture = candidate(t);
  const text = readFileSync(fixture.file(card), 'utf8').replaceAll('controls.shared.button-answer', 'controls.shared.other-answer');
  fixture.write('recipes/controls.shared.other-answer.yaml', text);
  passes(fixture);
  fixture.write('recipes/controls.shared.other-answer.yaml', `${text}colour: red\n`);
  refused(fixture, /recipes\/controls\.shared\.other-answer\.yaml: /);
});

test('a new older-shape recipe field in the catalog is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').slots = { label: {} }; });
  refused(fixture, /token_catalog\/02-controls\.tokens\.json: controls\.shared\.chip .*slots/);
});

test('a recipe under a field name that no list knows is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').anatomy = { root: {} }; });
  refused(fixture, /controls\.shared\.chip .*anatomy/);
});

test('a recipe outside the usual place in the catalog is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { data.controls.shared.chip.$extensions.other = { slots: {} }; });
  refused(fixture, /controls\.shared\.chip .*\$extensions\.other/);
});

test('a new recipe entry is refused, also when the list is grown to hold it', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { data.controls.shared.newthing = { $extensions: { 'app.caelos': { lifecycle: 'draft', variants: {} } } }; });
  fixture.edit(list, (data) => { data.entries['controls.shared.newthing'] = { fields: ['variants'] }; });
  refused(fixture, /older-recipes\.json: controls\.shared\.newthing .*may only shrink/, /02-controls\.tokens\.json: controls\.shared\.newthing .*new/);
});

test('a changed older recipe is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.button').defaultVariants.added = 'yes'; });
  refused(fixture, /02-controls\.tokens\.json: controls\.shared\.button .*defaultVariants.*changed/);
});

test('status and plain values stay allowed', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => {
    Object.assign(appOf(data, 'controls.shared.button'), { status: 'canon', statusBefore: 'draft', evidence: 'seen' });
    appOf(data, 'controls.shared.chip').note = 'a note';
  });
  passes(fixture);
});

test('an older recipe can leave when its list line leaves with it', (t) => {
  const fixture = candidate(t);
  fixture.edit(controls, (data) => { delete appOf(data, 'controls.shared.chip').shapeRadii; });
  refused(fixture, /older-recipes\.json: controls\.shared\.chip .*shapeRadii.*remove/);
  fixture.edit(list, (data) => {
    const entry = data.entries['controls.shared.chip'];
    entry.fields = entry.fields.filter((name) => name !== 'shapeRadii');
    if (!entry.fields.length) delete data.entries['controls.shared.chip'];
  });
  passes(fixture);
});

test('a missing list is refused', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file(list), fixture.file('token_catalog/moved.json'));
  refused(fixture, /older-recipes\.json/);
});

test('a card for an older recipe that builds a component is refused', (t) => {
  const fixture = candidate(t);
  fixture.edit(list, (data) => { delete data.entries['controls.shared.button'].card; });
  refused(fixture, /recipes\/controls\.shared\.button\.yaml: .*has both a card and an older recipe/);
});

test('a file in openeasel/ is refused', (t) => {
  const fixture = candidate(t);
  fixture.write('openeasel/button.json', '{}\n');
  refused(fixture, /openeasel\/button\.json: /);
});

test('a new template is refused, a changed one is not', (t) => {
  const fixture = candidate(t);
  appendFileSync(fixture.file('templates/button.mjs'), '// changed\n');
  passes(fixture);
  fixture.write('templates/card.mjs', 'export default {};\n');
  refused(fixture, /templates\/card\.mjs: a new template/);
});

test('a changed rule file needs an allowance that the base already holds', (t) => {
  const fixture = candidate(t);
  const rules = 'recipes/css-properties.txt';
  appendFileSync(fixture.file(rules), 'roundness\n');
  const sha256 = createHash('sha256').update(readFileSync(fixture.file(rules))).digest('hex');
  const allowance = { file: rules, sha256, words: 'Yes, add it.', date: '2026-12-25' };
  refused(fixture, /recipes\/css-properties\.txt: .*changed/, new RegExp(sha256));

  fixture.write(allowances, `${JSON.stringify([allowance])}\n`);
  refused(fixture, /recipes\/css-properties\.txt: /);

  const allowed = candidate(t, { before: (base) => base.write(allowances, `${JSON.stringify([allowance])}\n`) });
  appendFileSync(allowed.file(rules), 'roundness\n');
  passes(allowed);
});

test('an allowance with no words or date is refused', (t) => {
  const fixture = candidate(t);
  fixture.write(allowances, `${JSON.stringify([{ file: 'recipes/README.md', sha256: 'a'.repeat(64), words: ' ', date: 'today' }])}\n`);
  refused(fixture, /card-rules\.exceptions\.json: /);
});

test('a removed rule file is refused', (t) => {
  const fixture = candidate(t);
  renameSync(fixture.file('recipes/aria-names.txt'), fixture.file('aria-names.txt'));
  refused(fixture, /recipes\/aria-names\.txt: /);
});

test('a candidate from before the cards passes, unless it adds an older recipe', (t) => {
  const fixture = candidate(t, {
    before: (base) => {
      renameSync(base.file('recipes'), path.join(base.cwd, '.git/recipes-moved'));
      renameSync(base.file(list), path.join(base.cwd, '.git/list-moved'));
    },
  });
  passes(fixture);
  fixture.edit(controls, (data) => { appOf(data, 'controls.shared.chip').slots = {}; });
  refused(fixture, /controls\.shared\.chip .*slots/);
});
