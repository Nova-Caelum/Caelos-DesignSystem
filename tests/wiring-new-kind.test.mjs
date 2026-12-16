import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixture = path.join(repository, 'tests', 'fixtures', 'new-kind-wiring');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
const landFixture = path.join(repository, 'tests', 'fixtures', 'land-step');
const pinnedHeader = 'INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION';

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

async function prepare(t, id) {
  const temporary = mkdtempSync(path.join(tmpdir(), `engine-new-kind-${id}-`));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  const app = path.join(temporary, 'app');
  cpSync(repository, clone, { recursive: true, filter: (source) => !['node_modules', '.git'].includes(path.basename(source)) });
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'new-kind-test', GIT_AUTHOR_EMAIL: 'new-kind@example.invalid',
    GIT_COMMITTER_NAME: 'new-kind-test', GIT_COMMITTER_EMAIL: 'new-kind@example.invalid',
  };
  const controlsFile = path.join(clone, 'token_catalog', '02-controls.tokens.json');
  const controls = JSON.parse(readFileSync(controlsFile, 'utf8'));
  controls.controls.shared.switch = {
    $description: 'Fixture switch control awaiting its kind contract.',
    $extensions: { 'app.caelos': { lifecycle: 'placeholder' } },
    track: {
      $type: 'color',
      $value: '{primitives.shared.surface.button.bed}',
      $extensions: { 'app.caelos': { lifecycle: 'placeholder' } },
    },
    thumb: {
      $type: 'color',
      $value: '{primitives.shared.typography.tone.default}',
      $extensions: { 'app.caelos': { lifecycle: 'placeholder' } },
    },
  };
  writeFileSync(controlsFile, `${JSON.stringify(controls, null, 2)}\n`);
  for (const key of Object.keys(gitEnv)) if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], clone, gitEnv), 'git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], clone, gitEnv), 'git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'new-kind-test'], clone, gitEnv), 'git config name');
  requireSuccess(run('git', ['config', 'user.email', 'new-kind@example.invalid'], clone, gitEnv), 'git config email');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'new kind fixture'], clone, gitEnv), 'git commit');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'node_modules is unavailable');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');

  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) copyFileSync(path.join(landFixture, name), path.join(app, name));
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  requireSuccess(run('git', ['init', '--quiet'], app, gitEnv), 'app git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], app, gitEnv), 'app git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], app, gitEnv), 'app git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'new-kind-test'], app, gitEnv), 'app git config name');
  requireSuccess(run('git', ['config', 'user.email', 'new-kind@example.invalid'], app, gitEnv), 'app git config email');
  requireSuccess(run('git', ['add', '--all'], app, gitEnv), 'app git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'app fixture'], app, gitEnv), 'app git commit');

  mkdirSync(job);
  writeFileSync(path.join(job, 'job.json'), `${JSON.stringify({ id, chain: 'apply-try', platform: 'mobile', app: { folder: app } }, null, 2)}\n`);
  writeFileSync(path.join(job, 'source-screen'), '<button id="switch-control" role="switch" aria-label="Enable" onClick={handleToggle}>Enable</button>\n');
  writeFileSync(path.join(job, 'behaviours.json'), `${JSON.stringify({
    screen: 'source-screen',
    lines: [{
      id: 'toggle-setting', kind: 'action', handler: 'handleToggle',
      steps: [{ do: 'click', role: 'switch', name: 'Enable' }, { do: 'expect', role: 'switch', name: 'Enable', expect: 'visible' }],
    }],
  }, null, 2)}\n`);
  writeFileSync(path.join(job, 'reference'), 'switch reference\n');
  const server = fork(path.join(repository, 'tests', 'fixtures', 'engine-try', 'http-server.mjs'), [], {
    env: {
      ...process.env,
      CAELOS_FIXTURE_PAGE: '<!doctype html><button role="switch" aria-label="Enable">Enable</button>',
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  t.after(() => server.kill('SIGTERM'));
  const serverUrl = await new Promise((resolve, reject) => {
    server.once('message', ({ url }) => resolve(url));
    server.once('error', reject);
    server.once('exit', (code) => reject(new Error(`fixture HTTP server exited ${code}`)));
  });
  writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
    originalUrl: serverUrl,
    rebuiltUrl: serverUrl,
    commit: '0123456789abcdef0123456789abcdef01234567',
    pageStates: [{ name: 'focus-visible', before: [] }],
  }, null, 2)}\n`);

  const { runJob } = await import(pathToFileURL(path.join(clone, 'atelier-engine', 'lib', 'run.mjs')).href);
  const runWithFake = () => {
    const previous = process.env.CAELOS_CODEX_COMMAND;
    process.env.CAELOS_CODEX_COMMAND = path.join(fixture, 'fake-codex.mjs');
    try {
      return runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
    } finally {
      if (previous === undefined) delete process.env.CAELOS_CODEX_COMMAND;
      else process.env.CAELOS_CODEX_COMMAND = previous;
    }
  };
  return { clone, job, app, gitEnv, runWithFake };
}

function events(job) {
  return readFileSync(path.join(job, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

async function pauseAndConfirm(t, answer) {
  const work = await prepare(t, `new-kind-${answer.replace(':', '-')}`);
  const paused = work.runWithFake();
  assert.equal(paused.complete, false);
  assert.ok(readFileSync(path.join(work.job, 'kind-confirm.md'), 'utf8').startsWith(pinnedHeader));
  assert.equal(existsSync(path.join(work.clone, 'templates', 'switch.mjs')), false);
  requireSuccess(run(process.execPath, [path.join(work.clone, 'atelier-engine', 'cli.mjs'), 'confirm', '--job', work.job, `1=${answer}`], work.clone, work.gitEnv), 'ae confirm');
  return work;
}

test('a confirmed switch kind is templated, generated, assembled, and landed', async (t) => {
  const work = await pauseAndConfirm(t, 'new:switch');
  const result = work.runWithFake();
  assert.equal(result.complete, true);
  assert.ok(events(work.job).some((event) => event.kind === 'run.end' && event.status === 'ok'));
  assert.deepEqual(JSON.parse(readFileSync(path.join(work.job, 'template-land.json'), 'utf8')).landed, [
    { kind: 'switch', action: 'new', file: 'templates/switch.mjs' },
  ]);
  assert.equal(existsSync(path.join(work.clone, 'templates', 'switch.mjs')), true);
  const templateCommit = run('git', ['log', '-1', '--format=%H', '--', 'templates/switch.mjs'], work.clone, work.gitEnv).stdout.trim();
  assert.ok(templateCommit);
  assert.equal(events(work.job).find((event) => event.kind === 'node.enter' && event.node === 'integrate').base, templateCommit);
  assert.equal(JSON.parse(readFileSync(path.join(work.job, 'integrate.json'), 'utf8')).drafts[0].recipe.kind, 'switch');
  const generated = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.ok(generated.generated.includes('generated/components/Switch.tsx'), JSON.stringify(generated));
  assert.equal(existsSync(path.join(work.clone, 'generated', 'components', 'Switch.tsx')), true);
  assert.match(JSON.parse(readFileSync(path.join(work.job, 'assemble.json'), 'utf8')).source, /import \{ Switch \}/u);
  assert.equal(existsSync(path.join(work.app, 'app', 'new-kind', 'page.tsx')), true);
  requireSuccess(run('npm', ['run', 'check:kinds'], work.clone, work.gitEnv), 'check:kinds');
});

test('not-now skips the template and records a neededKind gap', async (t) => {
  const work = await pauseAndConfirm(t, 'not-now');
  const result = work.runWithFake();
  assert.equal(result.complete, true);
  assert.ok(events(work.job).some((event) => event.kind === 'run.end' && event.status === 'ok'));
  assert.equal(existsSync(path.join(work.clone, 'templates', 'switch.mjs')), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(work.job, 'template-land.json'), 'utf8')).landed, []);
  const integrate = JSON.parse(readFileSync(path.join(work.job, 'integrate.json'), 'utf8'));
  assert.deepEqual(integrate.drafts, []);
  assert.equal(integrate.gaps[0].neededKind, 'switch');
});
