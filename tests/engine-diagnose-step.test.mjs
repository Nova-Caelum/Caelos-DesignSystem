import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const diagnoseStep = path.join(repository, 'engine', 'steps', 'diagnose.mjs');

test('diagnose reads template requirements and reports current matched recipes', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-diagnose-step-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  writeFileSync(path.join(job, 'match.json'), `${JSON.stringify({
    matches: [
      { need: 'primary-action', match: 'controls.shared.button' },
      { need: 'menu', match: 'overlays.shared.menu' },
    ],
  }, null, 2)}\n`);

  const result = spawnSync(process.execPath, [diagnoseStep, 'diagnose', '--job', job], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);

  const requirements = JSON.parse(readFileSync(path.join(job, 'recipe-requirements.json'), 'utf8'));
  const { requiredFields: buttonRequiredFields } = await import('../templates/button.mjs');
  assert.deepEqual(requirements.templates.button, buttonRequiredFields);
  assert.deepEqual(requirements.entries[0], {
    entry: 'controls.shared.button',
    tier: 2,
    kind: 'button',
    requiredFields: buttonRequiredFields,
    missingFields: [],
    currentRecipe: requirements.entries[0].currentRecipe,
  });
  assert.equal(requirements.entries[0].currentRecipe.kind, 'button');
  assert.deepEqual(requirements.entries[1], {
    entry: 'overlays.shared.menu',
    tier: 3,
    kind: null,
    requiredFields: [],
    missingFields: [],
    currentRecipe: requirements.entries[1].currentRecipe,
  });
  assert.equal(Object.hasOwn(requirements.entries[1].currentRecipe, 'kind'), false);
});
