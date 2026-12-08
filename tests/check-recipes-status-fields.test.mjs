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

function fixture(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'catalog-status-fields-test-'));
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
      $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'provisional' } },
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

  const change = (fields) => {
    const document = JSON.parse(readFileSync(tierFile, 'utf8'));
    Object.assign(document.primitives.shared.notice.$extensions['app.caelos'], fields);
    writeFileSync(tierFile, `${JSON.stringify(document, null, 2)}\n`);
  };
  const run = () => spawnSync(process.execPath, [
    checker, '--base', 'HEAD', '--candidate', cwd, '--git-root', cwd,
  ], { cwd: root, encoding: 'utf8' });
  return { change, run };
}

test('status ruling bookkeeping alone does not require kind', (t) => {
  const { change, run } = fixture(t);
  change({ status: 'canon', statusBefore: 'provisional', statusRuling: 'Daniel 2026-12-04' });
  const result = run();
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test('a real recipe change still requires kind', (t) => {
  const { change, run } = fixture(t);
  change({
    status: 'canon',
    statusBefore: 'provisional',
    statusRuling: 'Daniel 2026-12-04',
    layerOrder: ['surface'],
  });
  const result = run();
  assert.equal(result.status, 1, `expected refusal, got ${result.stdout}${result.stderr}`);
  assert.match(result.stderr, new RegExp(`tier 1 entry ${entryName.replaceAll('.', '\\.')}.*requires kind`));
});
