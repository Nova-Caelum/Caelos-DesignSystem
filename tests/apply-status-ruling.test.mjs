import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const script = path.join(repository, 'scripts', 'apply-status-ruling.mjs');

function caelo(status, extra = {}) {
  return { $extensions: { 'app.caelos': { status, ...extra } } };
}

function fixture(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-status-ruling-'));
  const catalog = path.join(folder, 'token_catalog');
  const report = path.join(folder, 'status-ruling.md');
  mkdirSync(catalog);
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(path.join(catalog, '01-primitives.tokens.json'), `${JSON.stringify({
    primitive: {
      value: { ...caelo('provisional'), $type: 'color', $value: '#123456' },
      inventory: {
        ...caelo('open'),
        group: {
          nested: { ...caelo('provisional'), $type: 'color', $value: '#789abc' },
        },
      },
    },
  }, null, 2)}\n`);
  writeFileSync(path.join(catalog, '03-overlays.tokens.json'), `${JSON.stringify({
    overlays: {
      local: { ...caelo('provisional', { source: 'catalog' }), $type: 'color', $value: '#654321' },
    },
  }, null, 2)}\n`);
  writeFileSync(path.join(catalog, '05-product-units.tokens.json'), `${JSON.stringify({
    units: {
      chat: {
        composer: {
          ...caelo('composer-derived', { modeEvidence: { dark: 'Figma visual draft' } }),
          $type: 'color',
          $value: '#abcdef',
        },
      },
    },
  }, null, 2)}\n`);
  return { folder, catalog, report };
}

function run({ catalog, report }) {
  return spawnSync(process.execPath, [script, '--catalog', catalog, '--report', report], {
    cwd: repository,
    encoding: 'utf8',
  });
}

function readCatalog(catalog, file) {
  return JSON.parse(readFileSync(path.join(catalog, file), 'utf8'));
}

test('status ruling turns a provisional Tier 1 value into canon', (t) => {
  const files = fixture(t);
  const result = run(files);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entry = readCatalog(files.catalog, '01-primitives.tokens.json').primitive.value;
  assert.equal(entry.$extensions['app.caelos'].status, 'canon');
  assert.equal(entry.$extensions['app.caelos'].statusBefore, 'provisional');
  assert.equal(entry.$extensions['app.caelos'].statusRuling, 'Daniel 2026-12-04');
  assert.equal(entry.$value, '#123456');
});

test('status ruling leaves a valueless open row alone', (t) => {
  const files = fixture(t);
  const result = run(files);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entry = readCatalog(files.catalog, '01-primitives.tokens.json').primitive.inventory;
  assert.deepEqual(entry.$extensions['app.caelos'], { status: 'open' });
  assert.match(readFileSync(files.report, 'utf8'), /primitive\.inventory/u);
});

test('status ruling turns a Tier 5 composer-derived entry with Figma provenance into draft', (t) => {
  const files = fixture(t);
  const result = run(files);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entry = readCatalog(files.catalog, '05-product-units.tokens.json').units.chat.composer;
  assert.equal(entry.$extensions['app.caelos'].status, 'draft');
  assert.equal(entry.$extensions['app.caelos'].statusBefore, 'composer-derived');
  assert.equal(entry.$extensions['app.caelos'].statusRuling, 'Daniel 2026-12-04');
});

test('status ruling leaves a Tier 3 entry without Figma provenance alone', (t) => {
  const files = fixture(t);
  const result = run(files);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entry = readCatalog(files.catalog, '03-overlays.tokens.json').overlays.local;
  assert.deepEqual(entry.$extensions['app.caelos'], {
    status: 'provisional',
    source: 'catalog',
  });
});

test('a second status ruling run changes nothing', (t) => {
  const files = fixture(t);
  const first = run(files);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const snapshot = new Map([
    ...readdirSync(files.catalog).map((name) => [name, readFileSync(path.join(files.catalog, name), 'utf8')]),
    ['report', readFileSync(files.report, 'utf8')],
  ]);
  const second = run(files);
  assert.equal(second.status, 0, second.stderr || second.stdout);
  assert.match(second.stdout, /Changed 0 entries/u);
  assert.deepEqual(new Map([
    ...readdirSync(files.catalog).map((name) => [name, readFileSync(path.join(files.catalog, name), 'utf8')]),
    ['report', readFileSync(files.report, 'utf8')],
  ]), snapshot);
});
