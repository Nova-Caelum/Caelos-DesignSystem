// Steps to Tier 0: each recipe value's alias steps to its foundation token, and the shortest route
// that ends at the same foundation token in every mode. Fixture catalogs are written to a temp folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadCatalog, reportValue, routeIn, expand, recipeTokens, summarize, toCsv, main,
} from '../scripts/steps-to-tier0.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'steps-to-tier0.mjs');
const alias = (to, type = 'color') => ({ $type: type, $value: `{${to}}` });
const raw = (value, type = 'color') => ({ $type: type, $value: value });

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'steps-to-tier0-'));
  const files = {
    '00-foundations.tokens.json': { base: {
      color: { a: raw('#111111'), b: raw('#eeeeee') },
      space: { s4: raw('4px', 'dimension') },
    } },
    '00-semantic.dark.tokens.json': { sys: {
      ink: alias('base.color.a'),
      theme: alias('base.color.a'),
      'dark-only': alias('base.space.s4', 'dimension'),
    } },
    '00-semantic.light.tokens.json': { sys: {
      ink: alias('base.color.a'),
      theme: alias('base.color.b'),
    } },
    '01-primitives.tokens.json': { primitives: { p: {
      ink: alias('sys.ink'),
      theme: alias('sys.theme'),
      gap: alias('sys.dark-only', 'dimension'),
      loop1: alias('primitives.p.loop2'),
      loop2: alias('primitives.p.loop1'),
      missing: alias('sys.nowhere'),
    } } },
    '02-controls.tokens.json': { controls: { x: {
      $description: 'a recipe',
      ink: alias('primitives.p.ink'),
      theme: alias('primitives.p.theme'),
      direct: alias('base.space.s4', 'dimension'),
      gap: alias('primitives.p.gap', 'dimension'),
    } } },
  };
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), JSON.stringify(body));
  return dir;
}

const dir = fixture();
const catalog = loadCatalog(dir);
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('a value that reaches one foundation token in every mode can point straight at it', () => {
  const r = reportValue(catalog, 'controls.x.ink');
  assert.equal(r.status, 'shorter-route');
  assert.equal(r.steps, 3);
  assert.equal(r.shortest, 'base.color.a');
  assert.equal(r.shortestSteps, 1);
  assert.equal(r.saves, 2);
  assert.deepEqual(r.skipped, [{ name: 'primitives.p.ink', usedBy: 1 }, { name: 'sys.ink', usedBy: 1 }]);
});

test('a semantic token that switches value by theme stays on the route', () => {
  const r = reportValue(catalog, 'controls.x.theme');
  assert.deepEqual(r.ends, { dark: 'base.color.a', light: 'base.color.b' });
  assert.equal(r.status, 'shorter-route');
  assert.equal(r.shortest, 'sys.theme');
  assert.equal(r.shortestSteps, 2);
  assert.equal(r.saves, 1);
  assert.deepEqual(r.skipped.map((s) => s.name), ['primitives.p.theme']);
});

test('a value already pointing at its foundation token is the shortest', () => {
  const r = reportValue(catalog, 'controls.x.direct');
  assert.equal(r.status, 'shortest');
  assert.equal(r.steps, 1);
  assert.equal(r.saves, 0);
  assert.deepEqual(r.skipped, []);
});

test('a semantic token missing from one mode gets no shorter route', () => {
  const r = reportValue(catalog, 'controls.x.gap');
  assert.equal(r.status, 'not-provable');
  assert.equal(r.shortest, null);
  assert.equal(r.saves, 0);
  assert.match(r.note, /sys\.dark-only has no light value/);
});

test('cycles and missing names are unresolved, never shortened', () => {
  const loop = reportValue(catalog, 'primitives.p.loop1');
  assert.equal(loop.status, 'unresolved');
  assert.match(loop.note, /cycle/);
  const missing = reportValue(catalog, 'primitives.p.missing');
  assert.equal(missing.status, 'unresolved');
  assert.match(missing.note, /sys\.nowhere does not exist/);
});

test('a recipe name expands to every value under it; recipe tokens skip tier 0', () => {
  assert.deepEqual(expand(catalog, ['controls.x']), ['controls.x.direct', 'controls.x.gap', 'controls.x.ink', 'controls.x.theme']);
  assert.throws(() => expand(catalog, ['controls.nope']), /no token or recipe named controls\.nope/);
  assert.ok(recipeTokens(catalog).every((p) => !p.startsWith('base.') && !p.startsWith('sys.')));
  const s = summarize(expand(catalog, ['controls.x']).map((p) => reportValue(catalog, p)));
  assert.deepEqual(s, { values: 4, shortest: 1, shorterRoute: 2, stepsSaved: 3, notProvable: 1, unresolved: 0 });
});

test('the command line writes a CSV and exits 0; a bad name exits 2', () => {
  const csv = path.join(dir, 'out.csv');
  const ok = spawnSync(process.execPath, [SCRIPT, '--catalog', dir, '--csv', csv, 'controls.x'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /controls\.x\.ink {2}3 steps -> 1 via \{base\.color\.a\}/);
  const lines = readFileSync(csv, 'utf8').trim().split('\n');
  assert.equal(lines[0], 'value,type,status,steps_now,shortest_steps,saves,shortest_route,ends,skipped_tokens_used_by,note');
  assert.equal(lines.length, 5);
  assert.equal(main(['--catalog', dir, 'controls.nope']), 2);
});

test('on the real catalog, every shorter route ends at the same foundation token in every mode', () => {
  const real = loadCatalog();
  const rows = recipeTokens(real).map((p) => reportValue(real, p));
  assert.ok(rows.length > 0);
  assert.equal(rows.filter((r) => r.status === 'unresolved').length, 0, rows.filter((r) => r.status === 'unresolved').map((r) => r.note).join('\n'));
  for (const r of rows.filter((x) => x.status === 'shorter-route')) {
    assert.ok(r.shortestSteps < r.steps, r.value);
    for (const mode of real.modes) {
      const via = routeIn(real, mode, r.shortest);
      assert.equal(via.error, undefined, `${r.value} via ${r.shortest} (${mode})`);
      assert.equal(via.route.at(-1), r.ends[mode], `${r.value} via ${r.shortest} changes ${mode}`);
      assert.equal(via.route.length, r.shortestSteps, `${r.value}: ${r.shortest} is ${via.route.length - 1} steps from its foundation`);
    }
  }
  assert.equal(toCsv(rows).trim().split('\n').length, rows.length + 1);
});
