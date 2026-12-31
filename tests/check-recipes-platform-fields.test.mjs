import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-recipes.mjs');
const entryName = 'primitives.shared.notice';
const record = (fields) => ({ $extensions: { 'app.caelos': { lifecycle: 'promoted', ...fields } } });

function fixture(t, stated, own = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'catalog-platform-fields-test-'));
  const catalog = path.join(cwd, 'token_catalog');
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(catalog);
  for (const file of ['paint-families.json', 'recipe.schema.json']) {
    copyFileSync(path.join(root, 'token_catalog', file), path.join(catalog, file));
  }
  writeFileSync(path.join(catalog, 'tier-line.exceptions.json'), '[]\n');
  const tierFile = path.join(catalog, '01-primitives.tokens.json');
  writeFileSync(tierFile, `${JSON.stringify({
    primitives: { shared: { notice: {
      ...record(own),
      lines: { $type: 'number', $value: 2, ...record(stated) },
    } } },
  }, null, 2)}\n`);

  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('config', 'user.email', 'catalog-test@example.invalid');
  git('config', 'user.name', 'Catalog test');
  git('add', '.');
  git('commit', '-qm', 'base');

  const change = (edit) => {
    const document = JSON.parse(readFileSync(tierFile, 'utf8'));
    edit(document.primitives.shared.notice);
    writeFileSync(tierFile, `${JSON.stringify(document, null, 2)}\n`);
  };
  const run = () => spawnSync(process.execPath, [
    checker, '--base', 'HEAD', '--candidate', cwd, '--git-root', cwd,
  ], { cwd: root, encoding: 'utf8' });
  return { change, run };
}

const state = (node, platform) => { node.$extensions['app.caelos'].platform = platform; };

function passes(result) {
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
}

function refused(result) {
  assert.equal(result.status, 1, `expected refusal, got ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, new RegExp(`tier 1 entry ${entryName.replaceAll('.', '\\.')}.*requires kind`));
}

test('a first platform statement, on a value or its entry, does not require kind', (t) => {
  const { change, run } = fixture(t, {});
  change((notice) => { state(notice.lines, 'shared'); state(notice, 'shared'); });
  passes(run());
});

// An older record has no kind and no card. A check refuses a new kind on it (check:recipe-cards: "new fields of an older recipe format").
// So a token inside it must be free to change. The recipe record itself is not: see the tests below.
test('a changed value in an older record with no kind and no card does not require kind', (t) => {
  const { change, run } = fixture(t, {});
  change((notice) => { notice.lines.$value = 3; });
  passes(run());
});

test('a value that now links another value does not require kind', (t) => {
  const { change, run } = fixture(t, {});
  change((notice) => { notice.more = { $type: 'number', $value: 4, ...record({}) }; notice.lines.$value = '{primitives.shared.notice.more}'; });
  passes(run());
});

test('a value change beside a platform statement does not require kind', (t) => {
  const { change, run } = fixture(t, {});
  change((notice) => { state(notice.lines, 'shared'); notice.lines.$value = 3; });
  passes(run());
});

test('changing or removing the platform of a value does not require kind', (t) => {
  const { change, run } = fixture(t, { platform: 'mobile' });
  change((notice) => state(notice.lines, 'desktop'));
  passes(run());
  change((notice) => { delete notice.lines.$extensions['app.caelos'].platform; });
  passes(run());
});

test('a canon record with no kind and no card: a changed value does not require kind', (t) => {
  const { change, run } = fixture(t, {}, { status: 'canon' });
  change((notice) => { notice.lines.$value = 3; });
  passes(run());
});

// The rule looks at the record of the entry, not at what changed inside it. These are free as well.
test('a new value, a removed value and a changed description of a value do not require kind', (t) => {
  const { change, run } = fixture(t, {}, { status: 'canon' });
  change((notice) => { notice.more = { $type: 'number', $value: 4, ...record({}) }; });
  passes(run());
  change((notice) => { delete notice.more; notice.lines.$description = 'changed'; });
  passes(run());
  const removed = fixture(t, {}, { status: 'canon' });
  removed.change((notice) => { delete notice.lines; });
  passes(removed.run());
});

test('a canon record with no kind: a change of the record itself still requires kind', (t) => {
  const { change, run } = fixture(t, {}, { status: 'canon' });
  change((notice) => { notice.$extensions['app.caelos'].layerOrder = ['surface']; notice.lines.$value = 3; });
  refused(run());
});

test('a change of the recipe record itself still requires kind, with or without a changed value', (t) => {
  const { change, run } = fixture(t, {});
  change((notice) => { notice.$extensions['app.caelos'].layerOrder = ['surface']; });
  refused(run());
  change((notice) => { notice.lines.$value = 3; });
  refused(run());
});
