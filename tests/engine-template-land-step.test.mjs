import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildOlderButton } from './helpers/older-button.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const checkerFixtures = path.join(repository, 'tests', 'fixtures', 'check-template');
const fixtures = path.join(repository, 'tests', 'fixtures', 'template-land');

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

function writeJson(folder, name, value) {
  writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
}

function createWork(t, drafts, prepare) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-template-land-step-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'template-land-step-test',
    GIT_AUTHOR_EMAIL: 'template-land-step-test@example.invalid',
    GIT_COMMITTER_NAME: 'template-land-step-test',
    GIT_COMMITTER_EMAIL: 'template-land-step-test@example.invalid',
  };
  for (const key of Object.keys(gitEnv)) {
    if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  }
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['config', 'gc.auto', '0'], clone, gitEnv), 'git config gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], clone, gitEnv), 'git config maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'template-land-step-test'], clone, gitEnv), 'git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'template-land-step-test@example.invalid'], clone, gitEnv), 'git config user.email');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');
  mkdirSync(job);
  writeJson(job, 'job.json', { id: 'template-land-fixture' });
  writeJson(job, 'template-drafts.json', { drafts });
  prepare?.({ clone, job });
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'template-land fixture'], clone, gitEnv), 'git commit');
  return { clone, job, gitEnv };
}

function runStep(work, env = work.gitEnv) {
  return run(
    process.execPath,
    [path.join(work.clone, 'atelier-engine/steps/template-land.mjs'), 'template-land', '--job', work.job],
    work.clone,
    env,
  );
}

function record(job) {
  return JSON.parse(readFileSync(path.join(job, 'template-land.json'), 'utf8'));
}

function draft(kind, action, source, sample = { kind, layerOrder: ['control'] }) {
  return { kind, action, file: `templates/${kind}.mjs`, source, sample };
}

test('(a) a good new-kind draft lands, is committed, and is recorded', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const work = createWork(t, [draft('fixture', 'new', source)]);
  const before = run('git', ['rev-parse', 'HEAD'], work.clone, work.gitEnv).stdout.trim();

  requireSuccess(runStep(work), 'template-land step');

  assert.equal(readFileSync(path.join(work.clone, 'templates/fixture.mjs'), 'utf8'), source);
  assert.deepEqual(record(work.job), {
    landed: [{ kind: 'fixture', action: 'new', file: 'templates/fixture.mjs' }],
    refused: [],
  });
  assert.equal(Number(run('git', ['rev-list', '--count', `${before}..HEAD`], work.clone, work.gitEnv).stdout.trim()), 1);
  assert.equal(
    run('git', ['log', '-1', '--format=%s'], work.clone, work.gitEnv).stdout.trim(),
    'engine: template-land-fixture templates fixture',
  );
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(b) a check-5 failure is refused with the checker message and removed', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'bad-5-focus.mjs'), 'utf8');
  const work = createWork(t, [draft('fixture', 'new', source, { kind: 'fixture' })]);

  requireSuccess(runStep(work), 'refusing template-land step');

  assert.equal(existsSync(path.join(work.clone, 'templates/fixture.mjs')), false);
  assert.equal(record(work.job).landed.length, 0);
  assert.match(record(work.job).refused[0].failures.join('\n'), /FAIL check 5:.*outline: none/u);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(c) unsafe draft files are refused without touching their targets', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const work = createWork(t, [
    { ...draft('escape', 'new', source), file: '../x.mjs' },
    { ...draft('package', 'new', source), file: 'templates/../package.json' },
  ]);
  const packageBefore = readFileSync(path.join(work.clone, 'package.json'), 'utf8');

  requireSuccess(runStep(work), 'unsafe template-land step');

  assert.equal(existsSync(path.join(path.dirname(work.clone), 'x.mjs')), false);
  assert.equal(readFileSync(path.join(work.clone, 'package.json'), 'utf8'), packageBefore);
  assert.equal(record(work.job).landed.length, 0);
  assert.equal(record(work.job).refused.length, 2);
  assert.ok(record(work.job).refused.every(({ failures }) => failures.some((failure) => /safe template path|stay inside/u.test(failure))));
});

test('(d) an extend that changes another kind output is refused and restored', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  let original;
  const work = createWork(t, [draft('button', 'extend', `${source}\n// extended\n`, { kind: 'button', layerOrder: ['control'] })], ({ clone }) => {
    original = readFileSync(path.join(clone, 'templates/button.mjs'), 'utf8');
    writeFileSync(path.join(clone, 'generated/components/Other.tsx'), 'original other output\n');
  });
  const outputBefore = readFileSync(path.join(work.clone, 'generated/components/Other.tsx'), 'utf8');
  const fakeBin = path.join(work.clone, 'tests/fixtures/template-land/bin');

  requireSuccess(runStep(work, { ...work.gitEnv, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` }), 'refusing extend step');

  assert.equal(readFileSync(path.join(work.clone, 'templates/button.mjs'), 'utf8'), original);
  assert.equal(readFileSync(path.join(work.clone, 'generated/components/Other.tsx'), 'utf8'), outputBefore);
  assert.equal(record(work.job).landed.length, 0);
  assert.match(record(work.job).refused[0].failures.join('\n'), /generated\/components\/Other\.tsx.*another kind/u);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(f) an accepted extend commits its regenerated component with the template, so the commit is consistent', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const work = createWork(t, [draft('button', 'extend', `${source}\n// extended\n`, { kind: 'button', layerOrder: ['control'] })],
    ({ clone }) => buildOlderButton(clone));
  const before = run('git', ['rev-parse', 'HEAD'], work.clone, work.gitEnv).stdout.trim();
  const fakeBin = path.join(work.clone, 'tests/fixtures/template-land/bin-own');

  requireSuccess(runStep(work, { ...work.gitEnv, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` }), 'extend step');

  assert.equal(record(work.job).landed.length, 1);
  assert.equal(readFileSync(path.join(work.clone, 'generated/components/Button.tsx'), 'utf8'), 'rebuilt by fixture build\n');
  assert.deepEqual(
    run('git', ['diff', '--name-only', before, 'HEAD'], work.clone, work.gitEnv).stdout.trim().split('\n').sort(),
    ['generated/components/Button.tsx', 'templates/button.mjs'],
  );
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(g) a refused commit restores the tree, so the step can simply run again', (t) => {
  const source = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const work = createWork(t, [draft('fixture', 'new', source)]);
  const hooks = path.join(path.dirname(work.clone), 'refusing-hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho refused by fixture hook >&2\nexit 1\n', { mode: 0o755 });
  requireSuccess(run('git', ['config', 'core.hooksPath', hooks], work.clone, work.gitEnv), 'git config core.hooksPath');

  const refused = runStep(work);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /refused by fixture hook/u);
  assert.equal(existsSync(path.join(work.clone, 'templates/fixture.mjs')), false);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');

  requireSuccess(run('git', ['config', '--unset', 'core.hooksPath'], work.clone, work.gitEnv), 'git config --unset');
  requireSuccess(runStep(work), 'template-land rerun');
  assert.equal(record(work.job).landed.length, 1);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(h) landed new kinds pass the catalog template tests, because their samples are recorded in the test fixture', (t) => {
  const good = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const visual = readFileSync(path.join(checkerFixtures, 'visual.mjs'), 'utf8');
  const work = createWork(t, [
    draft('fixture', 'new', good),
    draft('glyph', 'new', visual, { kind: 'glyph', layerOrder: ['mark'] }),
  ]);
  const before = run('git', ['rev-parse', 'HEAD'], work.clone, work.gitEnv).stdout.trim();

  requireSuccess(runStep(work), 'new-kind template-land step');

  assert.equal(record(work.job).landed.length, 2);
  assert.deepEqual(
    run('git', ['diff', '--name-only', before, 'HEAD'], work.clone, work.gitEnv).stdout.trim().split('\n').sort(),
    ['templates/fixture.mjs', 'templates/glyph.mjs', 'tests/fixtures/templates/engine-samples.json.fixture'],
  );
  const samples = JSON.parse(readFileSync(path.join(work.clone, 'tests/fixtures/templates/engine-samples.json.fixture'), 'utf8'));
  assert.deepEqual(samples.glyph.record, { kind: 'glyph', layerOrder: ['mark'] });
  // A nested node --test inherits NODE_TEST_CONTEXT and then reports to this runner instead of failing itself.
  const suiteEnv = { ...work.gitEnv };
  delete suiteEnv.NODE_TEST_CONTEXT;
  // Every test file that loads the templates or their sample fixtures (grep tests/ for recipes.json.fixture and loadTemplates).
  const templateSuites = [
    'tests/kind-contracts.test.mjs', 'tests/templates.test.mjs', 'tests/focus-outline.test.mjs',
    'tests/role-coverage.test.mjs', 'tests/kind-match.test.mjs',
  ];
  // The assertions below read TAP lines; newer Node prints a different format unless asked.
  const suite = run(process.execPath, ['--test', '--test-reporter=tap', ...templateSuites], work.clone, suiteEnv);
  requireSuccess(suite, 'template test suites in the landed clone');
  assert.match(suite.stdout, /^# fail 0$/mu);
  assert.doesNotMatch(suite.stdout, /^# pass 0$/mu);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(i) an extend that only works with its own sample is refused, because the catalog fixture sample must still pass', (t) => {
  const good = readFileSync(path.join(checkerFixtures, 'good.mjs'), 'utf8');
  const needsSize = good.replace("export const requiredFields = ['kind', 'layerOrder'];", "export const requiredFields = ['kind', 'layerOrder', 'size'];");
  let original;
  const work = createWork(t, [draft('button', 'extend', needsSize, { kind: 'button', layerOrder: ['control'], size: 'small' })], ({ clone }) => {
    original = readFileSync(path.join(clone, 'templates/button.mjs'), 'utf8');
  });
  const fakeBin = path.join(work.clone, 'tests/fixtures/template-land/bin-own');

  requireSuccess(runStep(work, { ...work.gitEnv, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` }), 'refusing extend step');

  assert.equal(record(work.job).landed.length, 0);
  assert.match(record(work.job).refused[0].failures.join('\n'), /catalog test sample for button.*missing required field "size"/su);
  assert.equal(readFileSync(path.join(work.clone, 'templates/button.mjs'), 'utf8'), original);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});

test('(e) empty drafts exit zero and make no commit', (t) => {
  const work = createWork(t, []);
  const before = run('git', ['rev-parse', 'HEAD'], work.clone, work.gitEnv).stdout.trim();

  requireSuccess(runStep(work), 'empty template-land step');

  assert.deepEqual(record(work.job), { landed: [], refused: [] });
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone, work.gitEnv).stdout.trim(), before);
  assert.equal(run('git', ['status', '--porcelain'], work.clone, work.gitEnv).stdout, '');
});
