import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { renderRebuilt } from './fixtures/apply-hard/render-rebuilt.mjs';
import { declareShared } from './fixtures/declared-catalog.mjs';
import { buildOlderButton } from './helpers/older-button.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'apply-hard');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
const landFixture = path.join(repository, 'tests', 'fixtures', 'land-step');

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

function cleanGitEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return {
    ...env,
    GIT_AUTHOR_NAME: 'apply-hard-test',
    GIT_AUTHOR_EMAIL: 'apply-hard-test@example.invalid',
    GIT_COMMITTER_NAME: 'apply-hard-test',
    GIT_COMMITTER_EMAIL: 'apply-hard-test@example.invalid',
  };
}

function fixtureServer(root) {
  const child = fork(path.join(fixtures, 'file-server.mjs'), [], {
    env: { ...process.env, CAELOS_FIXTURE_ROOT: root },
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

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

test('hard-case screen runs through Apply and verifies the real rebuilt page', async (t) => {
  const started = performance.now();
  for (const name of ['craft', 'match', 'integrate', 'assemble']) {
    const schemaName = `${name}.schema.json`;
    const schema = parseJsonSchema(
      readFileSync(path.join(repository, 'atelier-engine', 'contracts', schemaName), 'utf8'),
      schemaName,
    );
    const outputName = name === 'craft' ? 'wireframe.json' : `${name}.json`;
    assert.doesNotThrow(() => validateJsonOutput(path.join(fixtures, outputName), schema, schemaName));
  }

  const mark = ['data', 'caelos', 'slot'].join('-');
  for (const name of ['index.html', 'source-screen', 'render-rebuilt.mjs', 'base.css.fixture', 'app.css', 'app.css.fixture', 'tokens.css']) {
    assert.equal(readFileSync(path.join(fixtures, name), 'utf8').includes(mark), false, `${name} hand-writes rebuilt slot markup`);
  }

  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-apply-hard-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  const app = path.join(temporary, 'app');
  const rebuilt = path.join(temporary, 'rebuilt');
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  // The fixture tests Apply's wiring, not the platform rule: its catalog copy declares every group.
  declareShared(path.join(clone, 'token_catalog'));
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');
  buildOlderButton(clone);
  const gitEnv = cleanGitEnvironment();
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], clone, gitEnv), 'git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], clone, gitEnv), 'git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'apply-hard-test'], clone, gitEnv), 'git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'apply-hard-test@example.invalid'], clone, gitEnv), 'git config user.email');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'hard-case fixture'], clone, gitEnv), 'git commit');

  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) {
    copyFileSync(path.join(landFixture, name), path.join(app, name));
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  writeFileSync(path.join(app, 'app', 'globals.css'), '@import "caelos-design-system-catalog/tokens.css";\n');
  requireSuccess(run('git', ['init', '--quiet'], app, gitEnv), 'app git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], app, gitEnv), 'app git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], app, gitEnv), 'app git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'apply-hard-test'], app, gitEnv), 'app git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'apply-hard-test@example.invalid'], app, gitEnv), 'app git config user.email');
  requireSuccess(run('git', ['add', '--all'], app, gitEnv), 'app git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'app fixture'], app, gitEnv), 'app git commit');
  const appBase = run('git', ['rev-parse', 'HEAD'], app, gitEnv).stdout.trim();

  mkdirSync(job);
  mkdirSync(rebuilt);
  for (const name of ['job.json', 'source-screen', 'behaviours.json', 'reference']) {
    copyFileSync(path.join(fixtures, name), path.join(job, name));
  }
  const jobConfig = readJson(path.join(job, 'job.json'));
  jobConfig.app = { folder: app };
  writeFileSync(path.join(job, 'job.json'), `${JSON.stringify(jobConfig, null, 2)}\n`);

  const originalServer = await fixtureServer(fixtures);
  const rebuiltServer = await fixtureServer(rebuilt);
  t.after(() => {
    originalServer.child.kill();
    rebuiltServer.child.kill();
  });
  writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
    originalUrl: originalServer.url,
    rebuiltUrl: rebuiltServer.url,
    commit: appBase,
    pageStates: [
      { name: 'rest', before: [] },
      { name: 'draft', before: [{ fill: { role: 'textbox', name: 'Message' }, value: 'Draft' }] },
      { name: 'commands', before: [{ click: { role: 'button', name: 'Open commands' } }] },
    ],
  }, null, 2)}\n`);

  const { runJob } = await import(pathToFileURL(path.join(clone, 'atelier-engine', 'lib', 'run.mjs')).href);
  const previousCodexCommand = process.env.CAELOS_CODEX_COMMAND;
  process.env.CAELOS_CODEX_COMMAND = path.join(fixtures, 'fake-codex.mjs');
  try {
    assert.throws(
      () => runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} }),
      /step verify-diff failed:[\s\S]*start the rebuilt app[\s\S]*resume/iu,
    );
    assert.equal(existsSync(path.join(job, 'land.json')), true, 'first pass did not land before verify-diff refused');
    await renderRebuilt({
      assembleFile: path.join(job, 'assemble.json'), clone, output: rebuilt, fixtures,
    });
    const result = runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
    assert.deepEqual(result, { complete: true, resumed: true });
  } finally {
    if (previousCodexCommand === undefined) delete process.env.CAELOS_CODEX_COMMAND;
    else process.env.CAELOS_CODEX_COMMAND = previousCodexCommand;
  }

  const dispositions = readJson(path.join(job, 'dispositions.json'));
  const changedApplyRows = dispositions.rows.filter((row) => row.outcome === 'apply'
    && row.canon && row.observed !== row.canon.value);
  const verify = readJson(path.join(job, 'verify-diff.json'));
  assert.deepEqual(verify, {
    explained: changedApplyRows.length,
    unexplained: 0,
    vanished: 0,
    unrealised: 0,
    changedUnmeasured: 0,
    neverMeasured: 0,
    neverMeasuredRebuilt: 0,
    needs: 8,
  });
  const liveRadius = dispositions.rows.find((row) => row.need === 'live-control'
    && row.state === 'rest' && row.property === 'border-top-left-radius');
  assert.equal(liveRadius?.outcome, 'apply');
  assert.equal(liveRadius?.canon?.value, '12px');
  assert.ok(dispositions.rows.some((row) => row.property === 'border-top-color'
    && row.follows === 'color' && row.canon), 'no border colour row follows the color canon');
  const rebuiltObservation = readJson(path.join(job, 'observed-rebuilt.json'));
  for (const need of ['open-commands-control', 'send-control']) {
    const heightRows = dispositions.rows.filter((row) => row.need === need
      && row.property === 'height' && row.outcome === 'apply');
    assert.ok(heightRows.length > 0, `${need} produced no height apply rows`);
    for (const heightRow of heightRows) {
      assert.equal(heightRow.canon.value, '34px');
      assert.equal(rebuiltObservation.needs[need].states[heightRow.state].style.height, '34px');
    }
  }
  const modelWidths = dispositions.rows.filter((row) => row.need === 'model-control' && row.property === 'width');
  assert.ok(modelWidths.length > 0, 'model pill produced no width rows');
  // Match maps width only for icon-only controls, so the labelled pill keeps its own width and gets no apply row.
  assert.ok(modelWidths.every((row) => row.outcome !== 'apply' && row.observed === '96px'), 'model pill width was classified for application');

  const original = readJson(path.join(job, 'observed.json'));
  for (const need of ['attach-file-item', 'voice-reply-item']) {
    assert.equal(original.needs[need].states.rest.present, false, `${need} was present at rest`);
    assert.equal(original.needs[need].states.commands.present, undefined, `${need} was absent in commands`);
  }
  for (const state of ['rest', 'draft', 'commands']) {
    assert.equal(original.needs['copy-message-control'].states[state].instances, 3);
  }
  const events = readFileSync(path.join(job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.kind === 'run.end' && event.status === 'ok'));
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 90_000, `hard-case chain took ${Math.round(elapsed)}ms`);
  t.diagnostic(`hard-case chain duration ${Math.round(elapsed)}ms; ${changedApplyRows.length} changed apply rows`);
});
