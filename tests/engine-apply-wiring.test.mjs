import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../engine/lib/clean-run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-wiring');
const contractNames = ['craft', 'match', 'integrate', 'assemble'];

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

test('apply-try runs the real Apply script steps end to end', { todo: 'W1/W2: script steps do not accept the runner call shape' }, (t) => {
  for (const name of contractNames) {
    const schemaName = `${name}.schema.json`;
    const schema = parseJsonSchema(
      readFileSync(path.join(repository, 'engine', 'contracts', schemaName), 'utf8'),
      schemaName,
    );
    assert.doesNotThrow(() => validateJsonOutput(path.join(fixtures, name === 'craft' ? 'wireframe.json' : `${name}.json`), schema, schemaName));
  }

  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-apply-wiring-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  const head = run('git', ['rev-parse', 'HEAD'], repository);
  requireSuccess(head, 'reading HEAD');
  requireSuccess(run('git', ['clone', '--quiet', '--shared', repository, clone], temporary), 'shared clone');
  requireSuccess(run('git', ['checkout', '--quiet', '--detach', head.stdout.trim()], clone), 'detached checkout');
  symlinkSync(path.join(repository, 'node_modules'), path.join(clone, 'node_modules'));

  mkdirSync(job);
  for (const name of ['job.json', 'source-screen', 'behaviours.json', 'reference']) {
    copyFileSync(path.join(fixtures, name), path.join(job, name));
  }

  const result = run(
    process.execPath,
    [path.join(clone, 'engine', 'cli.mjs'), 'run', '--job', job, '--model', 'gpt-5.6-sol'],
    clone,
    { ...process.env, CAELOS_CODEX_COMMAND: path.join(fixtures, 'fake-codex.mjs') },
  );
  assert.equal(result.status, 0, `Apply wiring failed:\n${result.stdout}${result.stderr}`);

  const events = readFileSync(path.join(job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.kind === 'run.end' && event.status === 'ok'));
  const chain = JSON.parse(readFileSync(path.join(clone, 'engine', 'chains', 'apply-try.chain.json'), 'utf8'));
  for (const step of chain.steps) {
    for (const output of step.outputs) {
      assert.equal(existsSync(path.join(job, output)), true, `${step.step} did not write ${output}`);
    }
  }
});
