import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../engine/lib/clean-run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const contracts = path.join(repository, 'engine', 'contracts');
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-wiring');
const cases = [
  { name: 'craft', fixture: 'wireframe.json', field: 'arrangement.0.region', invalidate: (value) => { value.arrangement[0].region = ''; } },
  { name: 'match', fixture: 'match.json', field: 'matches.0.match', invalidate: (value) => { value.matches[0].match = 42; } },
  { name: 'integrate', fixture: 'integrate.json', field: 'jobId', invalidate: (value) => { value.jobId = ''; } },
  { name: 'assemble', fixture: 'assemble.json', field: 'source', invalidate: (value) => { value.source = ''; } },
];

function loadValidator(name) {
  const schemaName = `${name}.schema.json`;
  return parseJsonSchema(readFileSync(path.join(contracts, schemaName), 'utf8'), schemaName);
}

test('all model contract schemas compile and accept their canned fixtures', async (t) => {
  for (const { name, fixture } of cases) {
    await t.test(name, () => {
      let validator;
      assert.doesNotThrow(() => { validator = loadValidator(name); });
      assert.doesNotThrow(() => validateJsonOutput(path.join(fixtures, fixture), validator));
    });
  }
});

test('all model contract schemas reject wrong output with its file and field path', async (t) => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-contract-schemas-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));

  for (const { name, fixture, field, invalidate } of cases) {
    await t.test(name, () => {
      const value = JSON.parse(readFileSync(path.join(fixtures, fixture), 'utf8'));
      invalidate(value);
      const outputFile = path.join(temporary, `${name}-invalid.json`);
      writeFileSync(outputFile, `${JSON.stringify(value, null, 2)}\n`);
      assert.throws(
        () => validateJsonOutput(outputFile, loadValidator(name)),
        (error) => error.message.includes(path.basename(outputFile)) && error.message.includes(field),
        `${name} should name ${path.basename(outputFile)} and ${field}`,
      );
    });
  }
});
