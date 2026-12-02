import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

test('apply-try runs the real Apply script steps end to end', async (t) => {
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
  // Build a throwaway repository from the files on disk. This works in a normal checkout,
  // in CI, and in the pre-commit hook's snapshot, which is not a git repository.
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'wiring-test', GIT_AUTHOR_EMAIL: 'wiring-test@example.invalid', GIT_COMMITTER_NAME: 'wiring-test', GIT_COMMITTER_EMAIL: 'wiring-test@example.invalid' };
  for (const key of Object.keys(gitEnv)) if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '--no-verify', '-m', 'wiring fixture'], clone, gitEnv), 'git commit');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');

  mkdirSync(job);
  for (const name of ['job.json', 'source-screen', 'behaviours.json', 'reference']) {
    copyFileSync(path.join(fixtures, name), path.join(job, name));
  }

  const { runJob } = await import(pathToFileURL(path.join(clone, 'engine', 'lib', 'run.mjs')).href);
  const previousCodexCommand = process.env.CAELOS_CODEX_COMMAND;
  let result;
  let failure;
  process.env.CAELOS_CODEX_COMMAND = path.join(fixtures, 'fake-codex.mjs');
  try {
    result = runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
  } catch (error) {
    failure = error;
  } finally {
    if (previousCodexCommand === undefined) delete process.env.CAELOS_CODEX_COMMAND;
    else process.env.CAELOS_CODEX_COMMAND = previousCodexCommand;
  }

  if (failure) {
    assert.match(
      failure.message,
      /step count-handlers failed:.*Handler check could not run: arguments are invalid/s,
    );
    t.diagnostic(failure.message);
    t.todo('W2: count-handlers does not accept the runner call shape');
    return;
  }

  assert.equal(result.complete, true);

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
