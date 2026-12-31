import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { installAppDependencies } from '../atelier-engine/lib/try.mjs';
import { finishJob } from '../atelier-engine/lib/finish.mjs';
import { expectedStates } from '../atelier-engine/lib/state-signoff.mjs';
import { scopeGateReport } from '../atelier-engine/lib/try-finish.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'engine-try');
const appFixture = path.join(repository, 'tests', 'fixtures', 'engine-finish', 'app');
const landFixture = path.join(repository, 'tests', 'fixtures', 'land-step');
const gitIdentity = {
  GIT_AUTHOR_NAME: 'engine-try-test',
  GIT_AUTHOR_EMAIL: 'engine-try@example.invalid',
  GIT_COMMITTER_NAME: 'engine-try-test',
  GIT_COMMITTER_EMAIL: 'engine-try@example.invalid',
};

function cleanGitEnvironment(extra = {}) {
  const env = { ...process.env, ...gitIdentity, ...extra };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') && !Object.hasOwn(gitIdentity, key)) delete env[key];
  }
  return env;
}

function run(command, args, cwd, env = cleanGitEnvironment()) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function success(command, args, cwd, env, label = command) {
  const result = run(command, args, cwd, env);
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
  return result;
}

function initialiseRepository(folder, env) {
  success('git', ['init', '--quiet'], folder, env, 'git init');
  // A fixture copy can exceed git's loose-object threshold; a detached auto-gc
  // would then still be writing into .git when the test deletes the folder.
  success('git', ['config', 'gc.auto', '0'], folder, env, 'git gc.auto');
  success('git', ['config', 'maintenance.auto', 'false'], folder, env, 'git maintenance.auto');
  success('git', ['config', 'user.name', 'engine-try-test'], folder, env, 'git user.name');
  success('git', ['config', 'user.email', 'engine-try@example.invalid'], folder, env, 'git user.email');
  success('git', ['add', '--all'], folder, env, 'git add');
  success('git', ['commit', '--quiet', '-m', 'fixture'], folder, env, 'git commit');
  return success('git', ['rev-parse', 'HEAD'], folder, env, 'git rev-parse').stdout.trim();
}

function enableRelativeHooks(folder, env) {
  const hooks = path.join(folder, '.husky', '_');
  mkdirSync(hooks, { recursive: true });
  const preCommit = path.join(hooks, 'pre-commit');
  if (!existsSync(preCommit)) {
    writeFileSync(preCommit, '#!/bin/sh\nexit 0\n');
    chmodSync(preCommit, 0o755);
  }
  success('git', ['config', 'core.hooksPath', '.husky/_'], folder, env, 'git core.hooksPath');
}

function setup(t, options = {}) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-try-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const designSystem = path.join(temporary, 'design-system');
  const app = path.join(temporary, 'app');
  const jobsRoot = path.join(temporary, 'jobs');
  const runsRoot = path.join(temporary, 'runs');
  cpSync(repository, designSystem, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  if (options.extraPackagePath) {
    const packageJson = JSON.parse(readFileSync(path.join(designSystem, 'package.json'), 'utf8'));
    packageJson.files = ['generated/', 'src/extra/'];
    writeFileSync(path.join(designSystem, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
    mkdirSync(path.join(designSystem, 'src', 'extra'), { recursive: true });
    copyFileSync(
      path.join(landFixture, 'extra-package-file.ts'),
      path.join(designSystem, 'src', 'extra', 'index.ts'),
    );
  }
  if (options.omitSuccessfulRunEnd) {
    const runFile = path.join(designSystem, 'atelier-engine', 'lib', 'run.mjs');
    const source = readFileSync(runFile, 'utf8');
    const expected = "  events.emit('run.end', null, { status: 'ok' });\n";
    assert.match(source, /events\.emit\('run\.end', null, \{ status: 'ok' \}\);/u);
    writeFileSync(runFile, source.replace(expected, ''));
  }
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'test needs the repository node_modules or NODE_PATH');
  symlinkSync(modules, path.join(designSystem, 'node_modules'), 'dir');
  const env = cleanGitEnvironment({
    CAELOS_CODEX_COMMAND: path.join(fixtures, 'fake-codex.mjs'),
    CAELOS_FAKE_TYPESCRIPT: path.join(modules, 'typescript'),
    PATH: `${path.join(fixtures, 'bin')}${path.delimiter}${process.env.PATH}`,
  });
  const designCommit = initialiseRepository(designSystem, env);
  enableRelativeHooks(designSystem, env);
  let designOrigin = null;
  if (options.designOrigin) {
    designOrigin = path.join(temporary, options.designOrigin === 'bare' ? 'design-origin.git' : 'missing-design-origin.git');
    if (options.designOrigin === 'bare') {
      success('git', ['init', '--bare', '--quiet', designOrigin], temporary, env, 'git init --bare');
    }
    success('git', ['remote', 'add', 'origin', designOrigin], designSystem, env, 'git remote add origin');
  }

  cpSync(appFixture, app, { recursive: true });
  for (const name of ['design-system-enforcer-gate.config.json', 'tokens.css']) {
    copyFileSync(path.join(landFixture, name), path.join(app, name));
  }
  mkdirSync(path.join(app, 'app', 'start'), { recursive: true });
  copyFileSync(path.join(fixtures, 'own-markup-screen.tsx'), path.join(app, 'app', 'start', 'page.tsx'));
  if (options.validNextConfig !== false) {
    copyFileSync(path.join(fixtures, 'next.config.mjs'), path.join(app, 'next.config.mjs'));
  } else {
    writeFileSync(path.join(app, 'next.config.mjs'), 'export default { transpilePackages: [] };\n');
  }
  writeFileSync(path.join(app, 'gate-baseline.json'), '{}\n');
  if (options.appNodeModulesSymlink) {
    const sharedModules = path.join(temporary, 'shared-app-node-modules');
    mkdirSync(path.join(sharedModules, 'caelos-design-system-catalog'), { recursive: true });
    writeFileSync(path.join(sharedModules, 'caelos-design-system-catalog', 'package.json'), '{}\n');
    symlinkSync(sharedModules, path.join(app, 'node_modules'), 'dir');
  }
  const appCommit = initialiseRepository(app, env);
  enableRelativeHooks(app, env);
  if (options.appNodeModules !== false && !options.appNodeModulesSymlink) {
    mkdirSync(path.join(app, 'node_modules', 'caelos-design-system-catalog'), { recursive: true });
    writeFileSync(path.join(app, 'node_modules', 'caelos-design-system-catalog', 'package.json'), '{}\n');
  }
  return {
    app, appCommit, designCommit, designSystem, env, jobsRoot, runsRoot, temporary,
    ...(designOrigin === null ? {} : { designOrigin }),
  };
}

function tryCommand(context, id, modeArgs, extra = {}) {
  return run(process.execPath, [
    path.join(context.designSystem, 'atelier-engine', 'cli.mjs'), 'try',
    ...modeArgs,
    ...(extra.platform === null ? [] : ['--platform', extra.platform ?? 'mobile']),
    '--id', id,
    '--jobs-root', context.jobsRoot,
    '--app-repo', context.app,
    '--app-commit', context.appCommit,
    '--runs-root', context.runsRoot,
    '--model', 'fixture-model',
    ...(extra.args ?? []),
  ], context.designSystem, { ...context.env, ...(extra.env ?? {}) });
}

function resumeTryCommand(context, id, extra = {}) {
  return run(process.execPath, [
    path.join(context.designSystem, 'atelier-engine', 'cli.mjs'), 'try',
    '--resume',
    '--id', id,
    '--jobs-root', context.jobsRoot,
    '--runs-root', context.runsRoot,
    '--model', 'fixture-model',
    ...(extra.args ?? []),
  ], context.designSystem, { ...context.env, ...(extra.env ?? {}) });
}

function jsonOutput(result) {
  return JSON.parse(result.stdout.trim());
}

async function fixtureServer(t) {
  const child = fork(path.join(fixtures, 'http-server.mjs'), [], {
    env: cleanGitEnvironment(),
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  t.after(() => child.kill('SIGTERM'));
  return new Promise((resolve, reject) => {
    child.once('message', ({ url }) => resolve(url));
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`fixture HTTP server exited ${code}`)));
  });
}

test('app dependency installation uses an injectable npm ci runner', (t) => {
  const appWorktree = mkdtempSync(path.join(tmpdir(), 'engine-private-install-'));
  t.after(() => rmSync(appWorktree, { recursive: true, force: true }));
  writeFileSync(path.join(appWorktree, 'package-lock.json'), '{}\n');
  const calls = [];
  const result = installAppDependencies(appWorktree, (command, args, cwd) => {
    calls.push({ command, args, cwd });
    mkdirSync(path.join(cwd, 'node_modules'));
    return { status: 0, stderr: '', stdout: '' };
  });
  assert.equal(result, 'npm ci');
  assert.deepEqual(calls, [{ command: 'npm', args: ['ci'], cwd: appWorktree }]);
  assert.equal(lstatSync(path.join(appWorktree, 'node_modules')).isSymbolicLink(), false);
});

test('ae try refuses uncovered handlers at the requested commit before creating a job', (t) => {
  const context = setup(t);
  const screen = 'app/start/page.tsx';
  // Neither the dirty working copy nor the list's screen path is authoritative.
  writeFileSync(path.join(context.app, screen), 'export default () => null;');
  const list = path.join(context.temporary, 'incomplete.json');
  writeFileSync(list, JSON.stringify({ screen: 'source-screen', lines: [] }));
  const observe = path.join(context.temporary, 'observe.json');
  const url = 'http://127.0.0.1:1';
  writeFileSync(observe, JSON.stringify({
    originalUrl: url, rebuiltUrl: url, pageStates: [{ name: 'rest', before: [] }],
  }));
  const result = tryCommand(context, 'uncovered', ['--screen', screen], {
    args: ['--observe', observe, '--behaviours', list],
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /onClick at 3:18.*handlePrimaryAction/u);
  assert.equal(existsSync(path.join(context.jobsRoot, 'uncovered')), false);
  assert.equal(existsSync(path.join(context.runsRoot, 'uncovered')), false);
});

test('finish preserves unrelated app debt and refuses incomplete gate evidence', () => {
  const old = { file: 'old.tsx', severity: 'error' };
  const raw = { files: 4, tokens: 200, errors: 1, findings: [old], namesNotReachingTier0: [old] };
  const outputs = [{ path: 'new.tsx' }];
  const report = scopeGateReport(raw, outputs, 1);
  assert.equal(report.errors, 0);
  assert.equal(report.fullErrors, 1);
  assert.deepEqual(report.namesNotReachingTier0, [old]);
  assert.equal(report.changedTierZeroFailures, 0);
  for (const file of ['new.tsx', '(project)']) {
    const rows = [old, { ...old, file }];
    const scoped = scopeGateReport({ ...raw, errors: 2, findings: rows, namesNotReachingTier0: rows }, outputs, 1);
    assert.equal(scoped.errors, 1);
    assert.equal(scoped.changedTierZeroFailures, 1);
  }
  for (const invalid of [{ namesNotReachingTier0: null }, { findings: [] }, { errors: 2 }, { tokens: 0 }]) {
    assert.throws(() => scopeGateReport({ ...raw, ...invalid }, outputs, 1), /Incomplete app gate/);
  }
});

test('ae try lays out and runs a screen job in isolated worktrees', async (t) => {
  const context = setup(t, { extraPackagePath: true, designOrigin: 'bare' });
  // Push only to the local bare fixture. Finish reads GitHub names from the fetch URLs.
  success('git', ['remote', 'set-url', '--push', 'origin', context.designOrigin], context.designSystem, context.env);
  success('git', ['remote', 'set-url', 'origin', 'https://github.com/fixture/catalog.git'], context.designSystem, context.env);
  success('git', ['remote', 'add', 'origin', 'https://github.com/fixture/app.git'], context.app, context.env);
  const url = (await fixtureServer(t)) + '/preview/screen';
  const observeFile = path.join(context.temporary, 'observe.json');
  writeFileSync(observeFile, `${JSON.stringify({
    originalUrl: url,
    rebuiltUrl: url,
    pageStates: [{ name: 'rest', before: [] }],
  }, null, 2)}\n`);
  const result = tryCommand(context, 'screen-job', ['--screen', 'app/start/page.tsx'], {
    platform: 'desktop',
    args: [
      '--observe', observeFile,
      '--behaviours', path.join(fixtures, 'own-markup-behaviours.json'),
      '--reference', path.join(fixtures, 'reference'),
    ],
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = jsonOutput(result);
  assert.equal(summary.status, 'ok');
  assert.equal(summary.jobFolder, path.join(context.jobsRoot, 'screen-job'));
  assert.equal(summary.designSystemWorktree, path.join(context.runsRoot, 'screen-job', 'ds'));
  assert.equal(summary.appWorktree, path.join(context.runsRoot, 'screen-job', 'app'));
  assert.equal(summary.behaviourVerified, true);
  const artifact = name => JSON.parse(readFileSync(path.join(summary.jobFolder, name), 'utf8'));
  const { finish, designSystem } = artifact('job.json');
  assert.deepEqual(designSystem, { folder: summary.designSystemWorktree }, 'the job says where its cards are');
  assert.equal(finish.app.baseCommit, context.appCommit);
  assert.equal(finish.designSystem.baseCommit, context.designCommit);
  assert.equal(finish.app.head, 'run/screen-job');
  assert.equal(finish.app.folder, summary.appWorktree);
  assert.equal(finish.designSystem.folder, summary.designSystemWorktree);
  assert.equal(artifact(finish.behaviourResults).summary.failed, 0, JSON.stringify(summary.finish));
  assert.equal(artifact(finish.behaviourResults).summary.total, 1);
  const gate = artifact(finish.gateResults);
  assert.equal(gate.contract.exitCode, 0);
  assert.equal(gate.contract.base, context.appCommit);
  assert.equal(gate.fullErrors, artifact(gate.fullReport).errors);
  assert.ok(Array.isArray(gate.namesNotReachingTier0));
  assert.ok(gate.tokens > 0 && gate.files > 0);
  assert.ok(artifact('output-hashes.json').app['app/engine-try/page.tsx']);
  assert.match(readFileSync(path.join(summary.jobFolder, 'run-summary.md'), 'utf8'), /Behaviour failures 0/u);
  await assert.rejects(finishJob({ jobFolder: summary.jobFolder }), /promote record/u);
  assert.deepEqual(finish.blockers, []);
  assert.equal(finish.app.repository, 'fixture/app');
  assert.equal(finish.app.dependency, '@caelos/design-system');
  // The page uses a card that is built, and no draft of the catalog: Daniel signs its states, not a promote record.
  writeFileSync(path.join(summary.jobFolder, 'signoff.json'), JSON.stringify({
    jobId: 'screen-job', route: 'states', status: 'approved', signedAt: '2026-12-25T10:00:00.000Z',
    signerWords: 'each state looks right', viewer: 'https://viewer.example.invalid/#screen-job',
    states: expectedStates(artifact('wireframe.json')).map((state) => ({ ...state, approved: true })),
  }));
  const started = await finishJob({
    jobFolder: summary.jobFolder,
    git: { push: async ({ head }) => assert.equal(head, 'run/screen-job') },
    github: { openPullRequest: async ({ repository }) => {
      assert.equal(repository, 'fixture/catalog');
      return { number: 23 };
    } },
  });
  assert.equal(started.status, 'waiting-design-system-merge');
  assert.equal(summary.previewCommand, `npm run dev --prefix ${summary.appWorktree}`);
  assert.match(summary.copyMethods.designSystemNodeModules, /^cp -R(?:c)?$/u);
  assert.equal(summary.copyMethods.appNodeModules, 'npm ci');
  assert.equal(lstatSync(path.join(summary.appWorktree, 'node_modules')).isSymbolicLink(), false);
  assert.ok(realpathSync(path.join(summary.appWorktree, 'node_modules')).startsWith(`${realpathSync(summary.appWorktree)}${path.sep}`));
  assert.equal(readFileSync(path.join(summary.jobFolder, 'source-screen'), 'utf8'), readFileSync(path.join(fixtures, 'own-markup-screen.tsx'), 'utf8'));
  assert.equal(readFileSync(path.join(summary.jobFolder, 'behaviours.json'), 'utf8'), readFileSync(path.join(fixtures, 'own-markup-behaviours.json'), 'utf8'));
  assert.equal(existsSync(path.join(summary.jobFolder, 'reference', 'NOTE.md')), true);
  assert.equal(success('git', ['branch', '--show-current'], summary.designSystemWorktree, context.env).stdout.trim(), 'run/screen-job');
  assert.equal(success('git', ['branch', '--show-current'], summary.appWorktree, context.env).stdout.trim(), 'run/screen-job');
  const events = readFileSync(path.join(summary.jobFolder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(events.some((event) => event.kind === 'run.end' && event.status === 'ok'));
  const landed = JSON.parse(readFileSync(path.join(summary.jobFolder, 'land.json'), 'utf8'));
  assert.equal(success('git', ['rev-parse', 'HEAD'], summary.appWorktree, context.env).stdout.trim(), landed.commit);
  assert.equal(existsSync(path.join(summary.appWorktree, 'app', 'engine-try', 'page.tsx')), true);
  assert.equal(
    readFileSync(path.join(summary.appWorktree, 'node_modules', 'caelos-design-system-catalog', 'generated', 'components', 'desktop', 'Button.tsx'), 'utf8'),
    readFileSync(path.join(summary.designSystemWorktree, 'generated', 'components', 'desktop', 'Button.tsx'), 'utf8'),
  );
  // The page uses the Button of its card, and the run says in plain words what its cards did.
  assert.match(readFileSync(path.join(summary.appWorktree, 'app', 'engine-try', 'page.tsx'), 'utf8'),
    /import \{ Button \} from 'caelos-design-system-catalog\/components\/desktop';[\s\S]*<Button label="Run" onClick=/u);
  assert.equal(summary.cardsReport, path.join(summary.jobFolder, 'cards-report.md'));
  for (const name of ['cards-report.md', 'run-summary.md']) {
    assert.match(readFileSync(path.join(summary.jobFolder, name), 'utf8'), /The platform is desktop\./u, name);
  }
  assert.equal(
    readFileSync(path.join(summary.appWorktree, 'node_modules', 'caelos-design-system-catalog', 'src', 'extra', 'index.ts'), 'utf8'),
    readFileSync(path.join(summary.designSystemWorktree, 'src', 'extra', 'index.ts'), 'utf8'),
  );
  assert.equal(existsSync(path.join(summary.appWorktree, '.next')), false, 'ae try must not start the preview');
});

test('ae try runs a brief job and copies hook shims into both fresh worktrees', (t) => {
  const context = setup(t);
  const result = tryCommand(context, 'brief-job', ['--brief', path.join(fixtures, 'brief.md')]);
  assert.equal(result.status, 0, result.stderr);
  const summary = jsonOutput(result);
  assert.equal(summary.status, 'ok');
  assert.equal(summary.chain, 'creative-try');
  assert.equal(summary.behaviourVerified, false);
  assert.equal(summary.behaviour, 'behaviour not verified');
  assert.deepEqual(JSON.parse(readFileSync(path.join(summary.jobFolder, 'behaviours.json'), 'utf8')), {
    screen: 'source-screen', lines: [],
  });
  assert.match(readFileSync(path.join(summary.jobFolder, 'reference', 'NONE.md'), 'utf8'), /no reference was supplied/iu);
  const job = JSON.parse(readFileSync(path.join(summary.jobFolder, 'job.json'), 'utf8'));
  assert.equal(job.chain, 'creative-try');
  assert.equal(job.platform, 'mobile');
  assert.equal(job.behaviourVerified, false);
  assert.equal(existsSync(path.join(summary.designSystemWorktree, '.husky', '_')), true);
  assert.equal(existsSync(path.join(summary.appWorktree, '.husky', '_')), true);
});

test('ae try reports a paused kind gate without syncing package files', (t) => {
  const context = setup(t);
  const result = tryCommand(context, 'paused-job', ['--brief', path.join(fixtures, 'brief.md')], {
    env: { CAELOS_FAKE_PAUSE: '1' },
  });
  assert.equal(result.status, 3, result.stderr);
  const summary = JSON.parse(result.stderr.trim().split('\n').at(-1));
  const confirmation = path.join(context.jobsRoot, 'paused-job', 'kind-confirm.md');
  assert.equal(summary.status, 'paused');
  assert.equal(summary.pausedAt, 'kind-gate');
  assert.equal(summary.confirm, confirmation);
  assert.match(result.stderr, /INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION/u);
  assert.ok(result.stderr.includes(`Next: ae confirm --job ${summary.jobFolder} …`));
  assert.match(result.stderr, /ae run --job .* --model fixture-model/u);
  assert.equal(
    existsSync(path.join(context.runsRoot, 'paused-job', 'app', 'node_modules', 'caelos-design-system-catalog', 'generated')),
    false,
    'paused try must not sync package files',
  );
});

test('(t) a paused ae try names the jobs-root kind answer store in job.json', (t) => {
  const context = setup(t);
  const result = tryCommand(context, 'kind-store-job', ['--brief', path.join(fixtures, 'brief.md')], {
    env: { CAELOS_FAKE_PAUSE: '1' },
  });
  assert.equal(result.status, 3, result.stderr);
  const job = JSON.parse(readFileSync(path.join(context.jobsRoot, 'kind-store-job', 'job.json'), 'utf8'));
  assert.equal(job.kindAnswers, path.join(context.jobsRoot, 'kind-answers.json'));
});

test('ae try resumes a confirmed job, reports ok, and syncs package files', (t) => {
  const context = setup(t);
  const paused = tryCommand(context, 'resumed-job', ['--brief', path.join(fixtures, 'brief.md')], {
    env: { CAELOS_FAKE_PAUSE: '1' },
  });
  assert.equal(paused.status, 3, paused.stderr);
  const jobFolder = path.join(context.jobsRoot, 'resumed-job');
  const confirm = run(process.execPath, [
    path.join(context.designSystem, 'atelier-engine', 'cli.mjs'),
    'confirm', '--job', jobFolder, '1=not-now',
  ], context.designSystem, context.env);
  assert.equal(confirm.status, 0, confirm.stderr);

  const resumed = resumeTryCommand(context, 'resumed-job', { env: { CAELOS_FAKE_PAUSE: '1' } });
  assert.equal(resumed.status, 0, resumed.stderr);
  const summary = jsonOutput(resumed);
  assert.equal(summary.status, 'ok');
  assert.equal(summary.jobFolder, jobFolder);
  assert.ok(summary.copyMethods.packageFiles.length > 0);
  assert.equal(
    existsSync(path.join(summary.appWorktree, 'node_modules', 'caelos-design-system-catalog', 'generated', 'components', 'mobile', 'Icon.tsx')),
    true,
  );
});

test('ae try --resume honors a rewind to generate', (t) => {
  const context = setup(t);
  const initial = tryCommand(context, 'rewound-job', ['--brief', path.join(fixtures, 'brief.md')]);
  assert.equal(initial.status, 0, initial.stderr);
  const summary = jsonOutput(initial);
  const rewind = run(process.execPath, [
    path.join(summary.designSystemWorktree, 'atelier-engine', 'cli.mjs'),
    'rewind', '--job', summary.jobFolder, '--to', 'generate',
  ], summary.designSystemWorktree, context.env);
  assert.equal(rewind.status, 0, rewind.stderr);
  assert.deepEqual(JSON.parse(rewind.stdout), {
    step: 'generate',
    steps: ['generate', 'assemble', 'count-handlers', 'land'],
  });

  const resumed = resumeTryCommand(context, 'rewound-job', {
    env: { CAELOS_FAKE_ASSEMBLE_MARKER: 'rewound' },
  });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(jsonOutput(resumed).status, 'ok');
  const events = readFileSync(path.join(summary.jobFolder, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  const boundary = events.findLastIndex(({ kind }) => kind === 'run.rewind');
  assert.deepEqual(
    events.slice(boundary + 1).filter(({ kind }) => kind === 'node.enter').map(({ node }) => node),
    ['generate', 'assemble', 'count-handlers', 'land'],
  );
  assert.match(readFileSync(path.join(summary.appWorktree, 'app', 'engine-try', 'page.tsx'), 'utf8'), /^\/\/ rewound/mu);
});

test('ae try fails by name when a zero-exit run has no terminal outcome event', (t) => {
  const context = setup(t, { omitSuccessfulRunEnd: true });
  const result = tryCommand(context, 'incomplete-job', ['--brief', path.join(fixtures, 'brief.md')]);
  assert.equal(result.status, 1, result.stderr);
  const summary = JSON.parse(result.stderr.trim().split('\n').at(-1));
  assert.equal(summary.status, 'failed');
  assert.equal(summary.failedStep, 'land');
  assert.match(result.stderr, /ae try failed at step land/iu);
});

function observeFile(context) {
  const file = path.join(context.temporary, 'refusal-observe.json');
  writeFileSync(file, JSON.stringify({
    originalUrl: 'http://127.0.0.1:0/original', rebuiltUrl: 'http://127.0.0.1:0/rebuilt', pageStates: [{ name: 'rest', before: [] }],
  }));
  return file;
}

const screenWithTargets = (context, ...targets) => ['--screen', 'app/start/page.tsx', '--observe', observeFile(context),
  ...targets.flatMap((target) => ['--target', target])];

test('ae try refuses invalid or missing prerequisites before creating job or run folders', async (t) => {
  const cases = [
    {
      name: 'target on a brief job',
      prepare: (context) => ({ context, mode: ['--brief', path.join(fixtures, 'brief.md'), '--target', 'app/page.tsx'] }),
      message: /--target requires --screen/iu,
    },
    {
      name: 'target given twice',
      prepare: (context) => ({ context, mode: screenWithTargets(context, 'app/page.tsx', './app/page.tsx') }),
      message: /--target app\/page\.tsx is given twice/iu,
    },
    {
      name: 'target missing at commit',
      prepare: (context) => ({ context, mode: screenWithTargets(context, 'app/missing.module.css') }),
      message: /--target app\/missing\.module\.css is not a file at --app-commit/iu,
    },
    {
      name: 'target with no path',
      prepare: (context) => ({ context, mode: [...screenWithTargets(context), '--target'] }),
      message: /usage/iu,
    },
    {
      name: 'both screen and brief',
      prepare: (context) => ({ context, mode: ['--screen', 'app/start/page.tsx', '--brief', path.join(fixtures, 'brief.md')] }),
      message: /choose exactly one.*--screen.*--brief/iu,
    },
    {
      name: 'neither screen nor brief',
      prepare: (context) => ({ context, mode: [] }),
      message: /choose exactly one.*--screen.*--brief/iu,
    },
    {
      name: 'no platform',
      prepare: (context) => ({ context, mode: ['--brief', path.join(fixtures, 'brief.md')], extra: { platform: null } }),
      message: /--platform must be mobile, desktop or shared: mobile and desktop use different catalog values/u,
    },
    {
      name: 'unknown platform',
      prepare: (context) => ({ context, mode: ['--brief', path.join(fixtures, 'brief.md')], extra: { platform: 'tablet' } }),
      message: /--platform must be mobile, desktop or shared/u,
    },
    {
      name: 'missing screen at commit',
      prepare: (context) => ({
        context,
        mode: ['--screen', 'app/missing/page.tsx', '--observe', path.join(context.temporary, 'unused-observe.json')],
      }),
      message: /screen.*app-commit.*fix/iu,
    },
    {
      name: 'run app node_modules is a symlink',
      setup: { appNodeModulesSymlink: true },
      prepare: (context) => ({ context, mode: ['--brief', path.join(fixtures, 'brief.md')] }),
      message: /node_modules.*symbolic link.*remove .*node_modules; ae try installs a private copy/iu,
      expected: (context) => [path.join(context.jobsRoot, 'refusal'), path.join(context.runsRoot, 'refusal')],
    },
    {
      name: 'next config does not transpile the catalog',
      setup: { validNextConfig: false },
      prepare: (context) => ({ context, mode: ['--brief', path.join(fixtures, 'brief.md')] }),
      message: /preview cannot compile generated components/iu,
    },
    {
      name: 'job folder exists',
      prepare(context) {
        mkdirSync(path.join(context.jobsRoot, 'refusal'), { recursive: true });
        return { context, mode: ['--brief', path.join(fixtures, 'brief.md')] };
      },
      message: /job folder.*already exists.*new --id/iu,
      expected: (context) => [path.join(context.jobsRoot, 'refusal')],
    },
    {
      name: 'run folder exists',
      prepare(context) {
        mkdirSync(path.join(context.runsRoot, 'refusal'), { recursive: true });
        return { context, mode: ['--brief', path.join(fixtures, 'brief.md')] };
      },
      message: /run folder.*already exists.*new --id/iu,
      expected: (context) => [path.join(context.runsRoot, 'refusal')],
    },
  ];
  for (const refusal of cases) {
    await t.test(refusal.name, (subtest) => {
      const context = setup(subtest, refusal.setup);
      const prepared = refusal.prepare(context);
      const result = tryCommand(prepared.context, 'refusal', prepared.mode, prepared.extra);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, refusal.message);
      const expected = new Set(refusal.expected?.(context) ?? []);
      for (const folder of [path.join(context.jobsRoot, 'refusal'), path.join(context.runsRoot, 'refusal')]) {
        assert.equal(existsSync(folder), expected.has(folder), `${refusal.name} unexpectedly changed ${folder}`);
      }
    });
  }
});

test('ae try refuses a missing rebuilt app before creating a screen job', async (t) => {
  const context = setup(t);
  const originalUrl = await fixtureServer(t);
  const rebuiltUrl = 'http://127.0.0.1:0/missing';
  const observe = path.join(context.temporary, 'observe.json');
  writeFileSync(observe, JSON.stringify({
    originalUrl, rebuiltUrl, pageStates: [{ name: 'rest', before: [] }],
  }));
  const result = tryCommand(context, 'missing-rebuild', ['--screen', 'app/start/page.tsx'], {
    args: ['--observe', observe],
  });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes(rebuiltUrl), result.stderr);
  assert.match(result.stderr, /start the rebuilt app server/u);
  assert.equal(existsSync(path.join(context.jobsRoot, 'missing-rebuild')), false);
  assert.equal(existsSync(path.join(context.runsRoot, 'missing-rebuild')), false);
});

test('ae try copies --observe config with the original commit', async (t) => {
  const context = setup(t);
  const url = await fixtureServer(t);
  const rebuiltUrl = await fixtureServer(t);
  const observeFile = path.join(context.temporary, 'observe-input.json');
  writeFileSync(observeFile, `${JSON.stringify({
    originalUrl: url,
    rebuiltUrl,
    pageStates: [{ name: 'rest', before: [] }],
  }, null, 2)}\n`);
  const result = tryCommand(context, 'observe-copy', ['--screen', 'app/start/page.tsx'], {
    args: ['--observe', observeFile],
    env: { CAELOS_FAKE_FAIL_STEP: 'match' },
  });
  assert.notEqual(result.status, 0);
  assert.deepEqual(JSON.parse(readFileSync(path.join(context.jobsRoot, 'observe-copy', 'observe.json'), 'utf8')), {
    originalUrl: url,
    rebuiltUrl,
    commit: context.appCommit,
    pageStates: [{ name: 'rest', before: [] }],
  });
});

test('ae try writes each --target to job.targets, so the one command carries them (CLS-163)', async (t) => {
  const context = setup(t);
  const observe = path.join(context.temporary, 'observe-input.json');
  writeFileSync(observe, JSON.stringify({
    originalUrl: await fixtureServer(t), rebuiltUrl: await fixtureServer(t), pageStates: [{ name: 'rest', before: [] }],
  }));
  const result = tryCommand(context, 'targets', ['--screen', 'app/start/page.tsx'], {
    args: ['--observe', observe, '--target', 'app/start/page.tsx', '--target', './app/page.tsx'],
    env: { CAELOS_FAKE_FAIL_STEP: 'match' },
  });
  assert.notEqual(result.status, 0);
  const job = JSON.parse(readFileSync(path.join(context.jobsRoot, 'targets', 'job.json'), 'utf8'));
  assert.deepEqual(job.targets, ['app/start/page.tsx', 'app/page.tsx']);
});

test('ae try reports a failed step and keeps both worktrees', (t) => {
  const context = setup(t);
  const result = tryCommand(context, 'failed-job', ['--brief', path.join(fixtures, 'brief.md')], {
    env: { CAELOS_FAKE_FAIL_STEP: 'match' },
  });
  assert.notEqual(result.status, 0);
  const summary = JSON.parse(result.stderr.trim().split('\n').at(-1));
  assert.equal(summary.status, 'failed');
  assert.equal(summary.failedStep, 'match');
  assert.equal(existsSync(summary.designSystemWorktree), true);
  assert.equal(existsSync(summary.appWorktree), true);
  assert.equal(success('git', ['branch', '--show-current'], summary.designSystemWorktree, context.env).stdout.trim(), 'run/failed-job');
  assert.equal(success('git', ['branch', '--show-current'], summary.appWorktree, context.env).stdout.trim(), 'run/failed-job');
});

test('(q) ae try pushes a paused run branch at start, after pause, and after resume', (t) => {
  const context = setup(t, { designOrigin: 'bare' });
  const id = 'origin-push-job';
  const paused = tryCommand(context, id, ['--brief', path.join(fixtures, 'brief.md')], {
    env: { CAELOS_FAKE_PAUSE: '1' },
  });
  assert.equal(paused.status, 3, paused.stderr);
  const pausedSummary = JSON.parse(paused.stderr.trim().split('\n').at(-1));
  const designWorktree = path.join(context.runsRoot, id, 'ds');
  assert.equal(
    success('git', ['rev-parse', `refs/heads/run/${id}`], context.designOrigin, context.env).stdout.trim(),
    success('git', ['rev-parse', 'HEAD'], designWorktree, context.env).stdout.trim(),
  );
  assert.equal(pausedSummary.designSystemPush.atStart, 'pushed');
  assert.equal(pausedSummary.designSystemPush.afterRun, 'pushed');
  assert.ok(paused.stderr.includes(
    `Or, to push the run branch too: ae try --resume --id ${id} --jobs-root ${context.jobsRoot} --runs-root ${context.runsRoot} --model fixture-model`,
  ));

  const jobFolder = path.join(context.jobsRoot, id);
  const confirm = run(process.execPath, [
    path.join(context.designSystem, 'atelier-engine', 'cli.mjs'),
    'confirm', '--job', jobFolder, '1=not-now',
  ], context.designSystem, context.env);
  assert.equal(confirm.status, 0, confirm.stderr);
  const resumed = resumeTryCommand(context, id, { env: { CAELOS_FAKE_PAUSE: '1' } });
  assert.equal(resumed.status, 0, resumed.stderr);
  const resumedSummary = jsonOutput(resumed);
  assert.equal(
    success('git', ['rev-parse', `refs/heads/run/${id}`], context.designOrigin, context.env).stdout.trim(),
    success('git', ['rev-parse', 'HEAD'], designWorktree, context.env).stdout.trim(),
  );
  assert.equal(resumedSummary.designSystemPush.atStart, null);
  assert.equal(resumedSummary.designSystemPush.afterRun, 'pushed');
});

test('(r) ae try records the absent design-system origin and runs normally', (t) => {
  const context = setup(t);
  const result = tryCommand(context, 'no-origin-job', ['--brief', path.join(fixtures, 'brief.md')]);
  assert.equal(result.status, 0, result.stderr);
  const summary = jsonOutput(result);
  assert.equal(summary.designSystemPush.atStart, 'no origin remote');
  assert.equal(summary.designSystemPush.afterRun, 'no origin remote');
});

test('(u) ae try refuses an unreachable design-system origin before running', (t) => {
  const context = setup(t, { designOrigin: 'missing' });
  const id = 'unreachable-origin-job';
  const result = tryCommand(context, id, ['--brief', path.join(fixtures, 'brief.md')]);
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(path.join(context.jobsRoot, id, 'events.jsonl')), false);
  assert.match(result.stderr, new RegExp(`push.*run/${id}`, 'iu'));
});
