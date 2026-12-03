import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { roleCoverage, roles } from '../engine/lib/kind-vocabulary.mjs';
import { loadTemplates } from '../scripts/generate-components.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const templates = await loadTemplates(path.join(root, 'templates'));
const require = createRequire(import.meta.url);
const { roles: ariaRoles } = require('aria-query');

const fixtureEntry = {
  name: 'controls.shared.fixture-button',
  tier: 2,
  file: '02-fixture.tokens.json',
  group: true,
  node: {
    $extensions: {
      'app.caelos': { kind: 'button' },
    },
  },
};
const coverage = roleCoverage({ templates, catalog: { entries: [fixtureEntry] } });

test('role coverage has one row for every aria-query role', () => {
  assert.deepEqual(coverage.map(({ role }) => role), roles());
});

test('abstract and deferred roles are classified before coverage', () => {
  for (const [role, definition] of ariaRoles) {
    if (definition.abstract) assert.equal(coverage.find((row) => row.role === role)?.status, 'abstract', role);
  }
  assert.equal(coverage.find((row) => row.role === 'graphics-document')?.status, 'deferred');
});

test('covered and open roles report their kinds and templates', () => {
  const button = coverage.find((row) => row.role === 'button');
  assert.equal(button?.status, 'covered');
  assert.deepEqual(button.kinds.map(({ kind }) => kind), ['button', 'disclosure']);
  assert.deepEqual(button.kinds.map(({ template }) => template), ['button.mjs', 'disclosure.mjs']);
  assert.equal(coverage.find((row) => row.role === 'switch')?.status, 'open');
  assert.equal(coverage.find((row) => row.role === 'visual')?.status, 'open');
});

test('catalog entries are attached to their recipe kind', () => {
  const button = coverage
    .find((row) => row.role === 'button')
    ?.kinds.find(({ kind }) => kind === 'button');
  assert.deepEqual(button?.entries, [fixtureEntry]);
});
