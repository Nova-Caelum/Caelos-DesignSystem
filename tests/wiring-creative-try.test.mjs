import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { cleanEnv, cloneRepository } from './helpers/clone.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-wiring');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
const landFixture = path.join(repository, 'tests', 'fixtures', 'land-step');
const contractNames = ['craft', 'match', 'integrate', 'assemble'];

function runSuccessfully(command, args, cwd, env = process.env, label = command) {
  const result = spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
  return result;
}

test('creative-try runs a brief-built job through land end to end', async (t) => {
  for (const name of contractNames) {
    const schemaName = `${name}.schema.json`;
    const schema = parseJsonSchema(
      readFileSync(path.join(repository, 'atelier-engine', 'contracts', schemaName), 'utf8'),
      schemaName,
    );
    assert.doesNotThrow(() => validateJsonOutput(path.join(fixtures, name === 'craft' ? 'wireframe.json' : `${name}.json`), schema, schemaName));
  }

  const { clone, parent } = cloneRepository(t);
  const [job, app] = ['job', 'app'].map((name) => path.join(parent, name));
  const gitEnv = { ...cleanEnv, GIT_AUTHOR_NAME: 'wiring-test', GIT_AUTHOR_EMAIL: 'wiring-test@example.invalid', GIT_COMMITTER_NAME: 'wiring-test', GIT_COMMITTER_EMAIL: 'wiring-test@example.invalid' };

  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) {
    copyFileSync(path.join(landFixture, name), path.join(app, name));
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  runSuccessfully('git', ['init', '--quiet'], app, gitEnv, 'app git init');
  runSuccessfully('git', ['config', 'gc.auto', '0'], app, gitEnv, 'app git config gc.auto');
  runSuccessfully('git', ['config', 'maintenance.auto', 'false'], app, gitEnv, 'app git config maintenance.auto');
  runSuccessfully('git', ['config', 'user.name', 'wiring-test'], app, gitEnv, 'app git config user.name');
  runSuccessfully('git', ['config', 'user.email', 'wiring-test@example.invalid'], app, gitEnv, 'app git config user.email');
  runSuccessfully('git', ['add', '--all'], app, gitEnv, 'app git add');
  runSuccessfully('git', ['commit', '--quiet', '-m', 'app fixture'], app, gitEnv, 'app git commit');
  const appBase = runSuccessfully('git', ['rev-parse', 'HEAD'], app, gitEnv).stdout.trim();

  mkdirSync(job);
  for (const name of ['behaviours.json', 'reference']) {
    copyFileSync(path.join(fixtures, name), path.join(job, name));
  }
  writeFileSync(path.join(job, 'brief.md'), 'Build a screen with a primary Run button.\n');
  const jobConfig = JSON.parse(readFileSync(path.join(fixtures, 'job.json'), 'utf8'));
  jobConfig.chain = 'creative-try';
  jobConfig.app = { folder: app };
  writeFileSync(path.join(job, 'job.json'), `${JSON.stringify(jobConfig, null, 2)}\n`);
  assert.equal(existsSync(path.join(job, 'brief.md')), true);
  assert.equal(existsSync(path.join(job, 'source-screen')), false);

  const { runJob } = await import(pathToFileURL(path.join(clone, 'atelier-engine', 'lib', 'run.mjs')).href);
  const previousCodexCommand = process.env.CAELOS_CODEX_COMMAND;
  const previousExpectedComponent = process.env.CAELOS_EXPECTED_GENERATED_COMPONENT;
  let result;
  process.env.CAELOS_CODEX_COMMAND = path.join(fixtures, 'fake-codex.mjs');
  process.env.CAELOS_EXPECTED_GENERATED_COMPONENT = 'generated/components/desktop/Button.tsx';
  try {
    result = runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
  } finally {
    if (previousCodexCommand === undefined) delete process.env.CAELOS_CODEX_COMMAND;
    else process.env.CAELOS_CODEX_COMMAND = previousCodexCommand;
    if (previousExpectedComponent === undefined) delete process.env.CAELOS_EXPECTED_GENERATED_COMPONENT;
    else process.env.CAELOS_EXPECTED_GENERATED_COMPONENT = previousExpectedComponent;
  }

  assert.equal(result.complete, true);
  const events = readFileSync(path.join(job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.kind === 'run.end' && event.status === 'ok'));
  assert.equal(existsSync(path.join(job, 'land.json')), true);
  const landed = JSON.parse(readFileSync(path.join(job, 'land.json'), 'utf8'));
  assert.equal(landed.baseCommit, appBase);
  assert.equal(landed.checkApp.exitCode, 0);
  assert.equal(readFileSync(path.join(app, 'app', 'apply-wiring', 'page.tsx'), 'utf8'), JSON.parse(readFileSync(path.join(fixtures, 'assemble.json'), 'utf8')).source);
  assert.equal(runSuccessfully('git', ['rev-parse', 'HEAD'], app, gitEnv).stdout.trim(), landed.commit);
  assert.deepEqual(
    runSuccessfully('git', ['show', '--format=', '--name-only', landed.commit], app, gitEnv).stdout.trim().split('\n'),
    ['app/apply-wiring/page.tsx'],
  );
  assert.equal(runSuccessfully('git', ['status', '--porcelain'], app, gitEnv).stdout.trim(), '');

  const chain = JSON.parse(readFileSync(path.join(clone, 'atelier-engine', 'chains', 'creative-try.chain.json'), 'utf8'));
  // There is no screen to draft a card from. The component without a card is a gap that says why, and no model is asked.
  assert.equal(events.some(({ node, model }) => node === 'integrate' && model), false);
  assert.equal(existsSync(path.join(job, 'integrate')), false);
  const { landed: cards, drafts, gaps, needComponents } = JSON.parse(readFileSync(path.join(job, 'generated-components.json'), 'utf8'));
  assert.deepEqual([cards, drafts], [[], []]);
  assert.deepEqual(gaps.map(({ id, needs }) => ({ id, needs })), [{ id: 'units.chat.composer-root', needs: ['primary-action'] }]);
  assert.match(gaps[0].reason, /no source screen/u);
  assert.equal(needComponents.find(({ need }) => need === 'stop-action').component, 'Button');
  for (const step of chain.steps) {
    for (const output of step.outputs) {
      assert.equal(existsSync(path.join(job, output)), true, `${step.step} did not write ${output}`);
    }
  }
});
