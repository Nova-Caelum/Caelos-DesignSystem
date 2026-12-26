import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NOTICE_LINE } from './helpers/written-cards.mjs';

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
  writeFileSync(path.join(job, 'job.json'), `${JSON.stringify({ id, chain: 'apply-try', platform: 'desktop', app: { folder: app } }, null, 2)}\n`);
  writeFileSync(path.join(job, 'source-screen'), `export default function Screen() {
  function handleSave() {}
  return <main><p id="saved-notice" role="status" aria-label="Saved">Saved</p><button id="save-action" onClick={handleSave}>Save</button></main>;
}
`);
  writeFileSync(path.join(job, 'behaviours.json'), `${JSON.stringify({
    screen: 'source-screen',
    lines: [{
      id: 'save-note', kind: 'action', handler: 'handleSave',
      steps: [{ do: 'click', role: 'button', name: 'Save' }, { do: 'expect', role: 'status', name: 'Saved', expect: 'visible' }],
    }],
  }, null, 2)}\n`);
  const server = fork(path.join(repository, 'tests', 'fixtures', 'engine-try', 'http-server.mjs'), [], {
    env: {
      ...process.env,
      CAELOS_FIXTURE_PAGE: '<!doctype html><p role="status" aria-label="Saved">Saved</p><button>Save</button>',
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
    pageStates: [{ name: 'rest', before: [] }],
  }, null, 2)}\n`);

  const { runJob } = await import(pathToFileURL(path.join(clone, 'atelier-engine', 'lib', 'run.mjs')).href);
  const runWithFake = () => {
    const before = { ...process.env };
    Object.assign(process.env, { CAELOS_CODEX_COMMAND: path.join(fixture, 'fake-codex.mjs'), CAELOS_FAKE_CARD: NOTICE_LINE.text });
    try {
      return runJob(job, { model: 'gpt-5.6-sol', catalogCheck: () => {} });
    } finally {
      for (const name of ['CAELOS_CODEX_COMMAND', 'CAELOS_FAKE_CARD']) {
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
      }
    }
  };
  return { clone, job, app, gitEnv, runWithFake };
}

function events(job) {
  return readFileSync(path.join(job, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

const read = (job, name) => JSON.parse(readFileSync(path.join(job, name), 'utf8'));

async function pauseAndConfirm(t, answer) {
  const work = await prepare(t, `new-kind-${answer.replace(/[:.]/gu, '-')}`);
  const paused = work.runWithFake();
  assert.equal(paused.complete, false);
  assert.ok(readFileSync(path.join(work.job, 'kind-confirm.md'), 'utf8').startsWith(pinnedHeader));
  assert.equal(existsSync(path.join(work.job, 'integrate.json')), false, 'no card is drafted before the answer');
  requireSuccess(run(process.execPath, [path.join(work.clone, 'atelier-engine', 'cli.mjs'), 'confirm', '--job', work.job, `1=${answer}`], work.clone, work.gitEnv), 'ae confirm');
  return work;
}

test('a confirmed new component is drafted, landed, built, assembled and put in the app', async (t) => {
  const work = await pauseAndConfirm(t, `new:${NOTICE_LINE.id}`);
  assert.equal(work.runWithFake().complete, true);
  assert.ok(events(work.job).some((event) => event.kind === 'run.end' && event.status === 'ok'));
  const { landed, drafts, gaps } = read(work.job, 'generated-components.json');
  assert.deepEqual([landed.map(({ id, component, needs }) => ({ id, component, needs })), drafts, gaps],
    [[{ id: NOTICE_LINE.id, component: 'NoticeLine', needs: ['saved-notice'] }], [], []]);
  const card = `recipes/${NOTICE_LINE.id}.yaml`;
  assert.equal(readFileSync(path.join(work.clone, card), 'utf8'), NOTICE_LINE.text);
  // Assemble works on the commit that has the card and its component.
  const cardCommit = run('git', ['log', '-1', '--format=%H', '--', card], work.clone, work.gitEnv).stdout.trim();
  assert.equal(events(work.job).find((event) => event.kind === 'node.enter' && event.node === 'assemble').base, cardCommit);
  assert.match(readFileSync(path.join(work.app, 'app', 'new-kind', 'page.tsx'), 'utf8'), /import \{ Button, NoticeLine \} from 'caelos-design-system-catalog\/components\/desktop'/u);
});

test('not-now drafts nothing: the page keeps its own markup, and the gap says why', async (t) => {
  const work = await pauseAndConfirm(t, 'not-now');
  assert.equal(work.runWithFake().complete, true);
  assert.deepEqual(read(work.job, 'integrate.json').rows, []);
  const { landed, drafts, gaps } = read(work.job, 'generated-components.json');
  assert.deepEqual([landed, drafts], [[], []]);
  assert.deepEqual(gaps.map(({ name, needs, reason }) => ({ name, needs, reason })), [{
    name: 'notice-line', needs: ['saved-notice'], reason: 'notice-line is not in the design system, and the answer was not now' }]);
  assert.match(readFileSync(path.join(work.app, 'app', 'new-kind', 'page.tsx'), 'utf8'), /<p role="status"/u);
  assert.equal(existsSync(path.join(work.clone, `recipes/${NOTICE_LINE.id}.yaml`)), false);
});
