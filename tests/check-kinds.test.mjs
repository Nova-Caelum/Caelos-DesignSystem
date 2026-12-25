import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { shrinkKindBaseline } from '../scripts/check-kinds.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-kinds.mjs');
const fixtureRoot = path.join(root, 'tests/fixtures/check-kinds');
const catalogFile = 'token_catalog/02-controls.tokens.json';

function materializeFixture(t) {
  const destination = mkdtempSync(path.join(tmpdir(), 'check-kinds-test-'));
  t.after(() => rmSync(destination, { recursive: true, force: true }));
  function copyFixtures(source, target) {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const sourcePath = path.join(source, entry.name);
      if (entry.isDirectory()) {
        copyFixtures(sourcePath, path.join(target, entry.name));
      } else if (entry.name.endsWith('.fixture')) {
        const targetPath = path.join(target, entry.name.slice(0, -'.fixture'.length));
        mkdirSync(path.dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, readFileSync(sourcePath));
      }
    }
  }
  copyFixtures(fixtureRoot, destination);
  return destination;
}

function readCatalog(candidate) {
  return JSON.parse(readFileSync(path.join(candidate, catalogFile), 'utf8'));
}

function writeCatalog(candidate, catalog) {
  writeFileSync(path.join(candidate, catalogFile), `${JSON.stringify(catalog, null, 2)}\n`);
}

function run(candidate) {
  return spawnSync(process.execPath, [checker, '--candidate', candidate], {
    cwd: root,
    encoding: 'utf8',
  });
}

test('(a) a matching kind baseline passes', (t) => {
  const candidate = materializeFixture(t);
  const result = run(candidate);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test('(b) a new entry without a kind fails and names it', (t) => {
  const candidate = materializeFixture(t);
  const catalog = readCatalog(candidate);
  catalog.controls.shared.alert = {
    $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
  };
  writeCatalog(candidate, catalog);
  const result = run(candidate);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /no-kind controls\.shared\.alert is new; give the entry a kind with a template, or run the kind gate/);
});

test('(c) a kind without a template fails and names it', (t) => {
  const candidate = materializeFixture(t);
  const catalog = readCatalog(candidate);
  catalog.controls.shared.notice.$extensions['app.caelos'].kind = 'notice';
  writeCatalog(candidate, catalog);
  const result = run(candidate);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /no-template notice is new; give the entry a kind with a template, or run the kind gate/);
});

test('(d) a fixed entry still in the baseline fails and names it', (t) => {
  const candidate = materializeFixture(t);
  const catalog = readCatalog(candidate);
  catalog.controls.shared.notice.$extensions['app.caelos'].kind = 'button';
  writeCatalog(candidate, catalog);
  const result = run(candidate);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /no-kind controls\.shared\.notice is fixed; remove it from kind-baseline\.json/);
});

test('(e) shrinking removes and returns exactly the fixed baseline entry', (t) => {
  const candidate = materializeFixture(t);
  const catalog = readCatalog(candidate);
  catalog.controls.shared.notice.$extensions['app.caelos'].kind = 'button';
  writeCatalog(candidate, catalog);

  assert.deepEqual(shrinkKindBaseline(candidate), ['no-kind controls.shared.notice']);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(candidate, 'token_catalog/kind-baseline.json'), 'utf8')),
    [],
  );
});

test('(f) shrinking never adds a new entry without a kind', (t) => {
  const candidate = materializeFixture(t);
  const catalog = readCatalog(candidate);
  catalog.controls.shared.alert = {
    $extensions: { 'app.caelos': { lifecycle: 'promoted' } },
  };
  writeCatalog(candidate, catalog);

  assert.deepEqual(shrinkKindBaseline(candidate), []);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(candidate, 'token_catalog/kind-baseline.json'), 'utf8')),
    ['no-kind controls.shared.notice'],
  );
  const result = run(candidate);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /no-kind controls\.shared\.alert is new; give the entry a kind with a template, or run the kind gate/);
});

test('(g) shrinking without a baseline returns empty and creates no file', (t) => {
  const candidate = materializeFixture(t);
  const baseline = path.join(candidate, 'token_catalog/kind-baseline.json');
  rmSync(baseline);

  assert.deepEqual(shrinkKindBaseline(candidate), []);
  assert.equal(existsSync(baseline), false);
});

// The same fixture with the real recipe cards, where the catalog entry of Button has lost its kind.
function withCards(t) {
  const candidate = materializeFixture(t);
  cpSync(path.join(root, 'recipes'), path.join(candidate, 'recipes'), { recursive: true });
  const catalog = readCatalog(candidate);
  delete catalog.controls.shared.button.$extensions['app.caelos'].kind;
  writeCatalog(candidate, catalog);
  return { candidate, catalog };
}

test('(h) an entry with a recipe card needs no kind', (t) => {
  const { candidate } = withCards(t);
  const result = run(candidate);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test('(i) a file in recipes/ that is not a card for the entry gives it nothing', (t) => {
  const { candidate, catalog } = withCards(t);
  // recipes/overlays.shared.alert.yaml holds shared styles. It is not a card.
  catalog.overlays = { shared: { alert: { $extensions: { 'app.caelos': { lifecycle: 'promoted' } } } } };
  writeCatalog(candidate, catalog);
  writeFileSync(path.join(candidate, 'recipes/controls.shared.button.yaml'), '');
  const result = run(candidate);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /no-kind overlays\.shared\.alert is new/);
  assert.match(result.stderr, /no-kind controls\.shared\.button is new/);
});

test('(j) an entry in the baseline is not called fixed because it has a card', (t) => {
  const { candidate } = withCards(t);
  const baseline = ['no-kind controls.shared.button', 'no-kind controls.shared.notice'];
  writeFileSync(path.join(candidate, 'token_catalog/kind-baseline.json'), JSON.stringify(baseline));
  const result = run(candidate);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(shrinkKindBaseline(candidate), []);
});
