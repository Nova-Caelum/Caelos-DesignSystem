import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { diagnose } from '../engine/steps/diagnose.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const diagnoseStep = path.join(repository, 'engine', 'steps', 'diagnose.mjs');

function jobWithMatches(t, matches) {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-diagnose-step-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  writeFileSync(path.join(job, 'match.json'), `${JSON.stringify({ matches }, null, 2)}\n`);
  return job;
}

function runDiagnose(job) {
  const result = spawnSync(process.execPath, [diagnoseStep, 'diagnose', '--job', job], {
    cwd: repository,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return JSON.parse(readFileSync(path.join(job, 'recipe-requirements.json'), 'utf8'));
}

test('diagnose reports required fields for an entry with a known kind', async (t) => {
  const job = jobWithMatches(t, [
    { need: 'primary-action', match: 'controls.shared.button' },
  ]);

  const requirements = runDiagnose(job);
  const { requiredFields: buttonRequiredFields } = await import('../templates/button.mjs');
  assert.deepEqual(requirements.templates.button, buttonRequiredFields);
  assert.deepEqual(requirements.entries[0], {
    entry: 'controls.shared.button',
    tier: 2,
    kind: 'button',
    requiredFields: buttonRequiredFields,
    missingFields: [],
    needsKind: false,
    currentRecipe: requirements.entries[0].currentRecipe,
  });
  assert.equal(requirements.entries[0].currentRecipe.kind, 'button');
});

test('diagnose reports that a kindless entry needs a kind', (t) => {
  const job = jobWithMatches(t, [
    { need: 'menu', match: 'overlays.shared.menu' },
  ]);

  const requirements = runDiagnose(job);
  assert.deepEqual(requirements.entries[0], {
    entry: 'overlays.shared.menu',
    tier: 3,
    kind: null,
    requiredFields: null,
    missingFields: null,
    needsKind: true,
    currentRecipe: requirements.entries[0].currentRecipe,
  });
  assert.equal(Object.hasOwn(requirements.entries[0].currentRecipe, 'kind'), false);
});

test('diagnose reports an unknown kind without throwing', async (t) => {
  const job = jobWithMatches(t, [
    { need: 'mystery', match: 'controls.shared.mystery' },
  ]);
  const catalog = [{
    tier: 2,
    value: {
      controls: {
        shared: {
          mystery: {
            $extensions: {
              'app.caelos': { kind: 'foo' },
            },
          },
        },
      },
    },
  }];

  const requirements = await diagnose({ jobFolder: job, catalog });
  assert.deepEqual(requirements.entries[0], {
    entry: 'controls.shared.mystery',
    tier: 2,
    kind: 'foo',
    requiredFields: null,
    missingFields: null,
    needsKind: false,
    unknownKind: true,
    currentRecipe: { kind: 'foo' },
  });
});
