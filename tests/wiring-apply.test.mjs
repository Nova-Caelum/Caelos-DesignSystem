import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chainSteps } from '../atelier-engine/lib/chain.mjs';
import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { declareShared } from './fixtures/declared-catalog.mjs';
import { giveOlderButton } from './helpers/older-button.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-wiring');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
const landFixture = path.join(repository, 'tests', 'fixtures', 'land-step');
const contractNames = ['craft', 'match', 'integrate', 'assemble'];

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

function fixtureServer(source) {
  const child = fork(path.join(repository, 'tests', 'fixtures', 'engine-try', 'http-server.mjs'), [], {
    env: { ...process.env, CAELOS_FIXTURE_PAGE: source },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  return new Promise((resolve, reject) => {
    child.once('message', ({ url }) => resolve({ child, url }));
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== null && code !== 0) reject(new Error(`fixture server exited ${code}`));
    });
  });
}

test('apply-try runs the real Apply script steps end to end', async (t) => {
  for (const name of contractNames) {
    const schemaName = `${name}.schema.json`;
    const schema = parseJsonSchema(
      readFileSync(path.join(repository, 'atelier-engine', 'contracts', schemaName), 'utf8'),
      schemaName,
    );
    assert.doesNotThrow(() => validateJsonOutput(path.join(fixtures, name === 'craft' ? 'wireframe.json' : `${name}.json`), schema, schemaName));
  }

  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-apply-wiring-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  const app = path.join(temporary, 'app');
  // Build a throwaway repository from the files on disk. This works in a normal checkout,
  // in CI, and in the pre-commit hook's snapshot, which is not a git repository.
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  // The fixture tests Apply's wiring, not the platform rule: its catalog copy declares every group.
  declareShared(path.join(clone, 'token_catalog'));
  giveOlderButton(clone);
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'wiring-test', GIT_AUTHOR_EMAIL: 'wiring-test@example.invalid', GIT_COMMITTER_NAME: 'wiring-test', GIT_COMMITTER_EMAIL: 'wiring-test@example.invalid' };
  for (const key of Object.keys(gitEnv)) if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], clone, gitEnv), 'git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], clone, gitEnv), 'git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'wiring-test'], clone, gitEnv), 'git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'wiring-test@example.invalid'], clone, gitEnv), 'git config user.email');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '--no-verify', '-m', 'wiring fixture'], clone, gitEnv), 'git commit');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');

  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) {
    copyFileSync(path.join(landFixture, name), path.join(app, name));
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  requireSuccess(run('git', ['init', '--quiet'], app, gitEnv), 'app git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], app, gitEnv), 'app git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], app, gitEnv), 'app git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'wiring-test'], app, gitEnv), 'app git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'wiring-test@example.invalid'], app, gitEnv), 'app git config user.email');
  requireSuccess(run('git', ['add', '--all'], app, gitEnv), 'app git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'app fixture'], app, gitEnv), 'app git commit');
  const appBase = run('git', ['rev-parse', 'HEAD'], app, gitEnv).stdout.trim();

  const page = (background) => `<!doctype html><html><body><button aria-label="Run" style="background-color:${background};width:32px;height:32px">Run</button></body></html>`;
  const originalServer = await fixtureServer(page('rgb(70, 86, 130)'));
  const rebuiltServer = await fixtureServer(page('rgb(103, 139, 236)'));
  t.after(() => {
    originalServer.child.kill();
    rebuiltServer.child.kill();
  });

  mkdirSync(job);
  for (const name of ['job.json', 'source-screen', 'behaviours.json', 'reference']) {
    copyFileSync(path.join(fixtures, name), path.join(job, name));
  }
  const jobConfig = JSON.parse(readFileSync(path.join(job, 'job.json'), 'utf8'));
  jobConfig.app = { folder: app };
  writeFileSync(path.join(job, 'job.json'), `${JSON.stringify(jobConfig, null, 2)}\n`);
  writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
    originalUrl: originalServer.url,
    rebuiltUrl: rebuiltServer.url,
    commit: appBase,
    pageStates: [{ name: 'draft', before: [] }],
  }, null, 2)}\n`);

  const { runJob } = await import(pathToFileURL(path.join(clone, 'atelier-engine', 'lib', 'run.mjs')).href);
  const previousCodexCommand = process.env.CAELOS_CODEX_COMMAND;
  const previousExpectedComponent = process.env.CAELOS_EXPECTED_GENERATED_COMPONENT;
  let result;
  process.env.CAELOS_CODEX_COMMAND = path.join(fixtures, 'fake-codex.mjs');
  process.env.CAELOS_EXPECTED_GENERATED_COMPONENT = 'generated/components/Button.tsx';
  try {
    result = runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
  } finally {
    if (previousCodexCommand === undefined) delete process.env.CAELOS_CODEX_COMMAND;
    else process.env.CAELOS_CODEX_COMMAND = previousCodexCommand;
    if (previousExpectedComponent === undefined) delete process.env.CAELOS_EXPECTED_GENERATED_COMPONENT;
    else process.env.CAELOS_EXPECTED_GENERATED_COMPONENT = previousExpectedComponent;
  }

  assert.equal(result.complete, true);

  const dispositions = JSON.parse(readFileSync(path.join(job, 'dispositions.json'), 'utf8'));
  assert.ok(dispositions.rows.some((row) => row.need === 'primary-action'
    && row.state === 'draft'
    && row.property === 'background-color'
    && row.outcome === 'apply'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(job, 'verify-diff.json'), 'utf8')), {
    explained: 1,
    unexplained: 0,
    vanished: 0,
    unrealised: 0,
    changedUnmeasured: 0,
    neverMeasured: 0,
    neverMeasuredRebuilt: 0,
    needs: 1,
  });
  assert.equal(JSON.parse(readFileSync(path.join(job, 'identity-match.json'), 'utf8')).send_button_corrected, true);

  const events = readFileSync(path.join(job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.kind === 'run.end' && event.status === 'ok'));
  const generateCommit = run('git', ['rev-parse', 'HEAD'], clone).stdout.trim();
  const assembleEnter = events.find((event) => event.kind === 'node.enter' && event.node === 'assemble');
  assert.equal(assembleEnter.base, generateCommit);
  const landed = JSON.parse(readFileSync(path.join(job, 'land.json'), 'utf8'));
  assert.equal(landed.baseCommit, appBase);
  assert.equal(landed.checkApp.exitCode, 0);
  assert.equal(readFileSync(path.join(app, 'app', 'apply-wiring', 'page.tsx'), 'utf8'), JSON.parse(readFileSync(path.join(fixtures, 'assemble.json'), 'utf8')).source);
  assert.equal(run('git', ['rev-parse', 'HEAD'], app, gitEnv).stdout.trim(), landed.commit);
  assert.deepEqual(
    run('git', ['show', '--format=', '--name-only', landed.commit], app, gitEnv).stdout.trim().split('\n'),
    ['app/apply-wiring/page.tsx'],
  );
  assert.equal(run('git', ['status', '--porcelain'], app, gitEnv).stdout.trim(), '');
  const chain = JSON.parse(readFileSync(path.join(clone, 'atelier-engine', 'chains', 'apply-try.chain.json'), 'utf8'));
  const diagnose = chain.steps.find((step) => step.step === 'diagnose');
  const kindGate = chain.steps.find((step) => step.step === 'kind-gate');
  const template = chain.steps.find((step) => step.step === 'template');
  const templateLand = chain.steps.find((step) => step.step === 'template-land');
  const integrate = chain.steps.find((step) => step.step === 'integrate');
  assert.deepEqual(diagnose.inputs, ['wireframe.json', 'match.json', 'behaviours.json']);
  assert.deepEqual(diagnose.outputs, ['recipe-requirements.json', 'kind-matches.json']);
  assert.deepEqual(kindGate.inputs, ['kind-matches.json']);
  assert.deepEqual(kindGate.outputs, ['kind-decisions.json', 'kind-confirm.md', 'kind-confirm.json']);
  assert.deepEqual(template.inputs, ['kind-decisions.json', 'kind-matches.json', 'wireframe.json', 'reference']);
  assert.deepEqual(template.outputs, ['template-drafts.json']);
  assert.deepEqual(templateLand.inputs, ['template-drafts.json']);
  assert.deepEqual(templateLand.outputs, ['template-land.json']);
  assert.ok(integrate.inputs.includes('recipe-requirements.json'));
  assert.ok(integrate.inputs.includes('kind-matches.json'));
  assert.ok(integrate.inputs.includes('kind-decisions.json'));
  assert.ok(integrate.inputs.includes('template-land.json'));
  assert.ok(integrate.inputs.includes('dispositions.json'));
  for (const step of chainSteps(chain, 'templates')) {
    for (const output of step.outputs) {
      assert.equal(existsSync(path.join(job, output)), true, `${step.step} did not write ${output}`);
    }
  }
});
