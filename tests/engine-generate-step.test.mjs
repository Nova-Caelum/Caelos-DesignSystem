import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'generate-step');

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

function catalogSnapshot(repo) {
  const directory = path.join(repo, 'token_catalog');
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => /^0[0-5]-.*\.tokens\.json$/u.test(name))
      .sort()
      .map((name) => [name, readFileSync(path.join(directory, name), 'utf8')]),
  );
}

function createWork(t, integrateFixture, prepare) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-generate-step-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'generate-step-test', GIT_AUTHOR_EMAIL: 'generate-step-test@example.invalid', GIT_COMMITTER_NAME: 'generate-step-test', GIT_COMMITTER_EMAIL: 'generate-step-test@example.invalid' };
  for (const key of Object.keys(gitEnv)) {
    if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  }
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '--no-verify', '-m', 'generate-step fixture'], clone, gitEnv), 'git commit');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');
  mkdirSync(job);
  copyFileSync(path.join(fixtures, 'job.json'), path.join(job, 'job.json'));
  copyFileSync(path.join(fixtures, integrateFixture), path.join(job, 'integrate.json'));
  prepare?.({ clone, job });
  return { clone, job };
}

function runGenerate({ clone, job }) {
  return run(process.execPath, [path.join(clone, 'engine', 'steps', 'generate.mjs'), 'generate', '--job', job], clone);
}

test('generate step lands Integrate drafts, builds, and records generated components', (t) => {
  const work = createWork(t, 'complete-existing.json', ({ clone }) => {
    const catalogFile = path.join(clone, 'token_catalog', '02-controls.tokens.json');
    const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
    delete catalog.controls.shared.button.$extensions['app.caelos'].kind;
    writeFileSync(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
  });

  const result = runGenerate(work);
  requireSuccess(result, 'generate step');

  const catalog = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  const button = catalog.controls.shared.button;
  assert.equal(
    button.$description,
    'Express shared action emphasis, size and button states.',
    'the entry outside app.caelos changed',
  );
  assert.deepEqual(
    {
      kind: button.$extensions['app.caelos'].kind,
      lifecycle: button.$extensions['app.caelos'].lifecycle,
      draftedBy: button.$extensions['app.caelos'].draftedBy,
      gapFill: button.$extensions['app.caelos'].gapFill,
    },
    { kind: 'button', lifecycle: 'draft', draftedBy: 'try-gen', gapFill: 'reference' },
  );
  assert.equal(existsSync(path.join(work.clone, 'generated', 'components', 'Button.tsx')), true);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.equal(record.jobId, 'try-gen');
  assert.ok(record.generated.includes('generated/components/Button.tsx'));
  assert.ok(Array.isArray(record.gaps));
});

test('generate step with no drafts preserves the catalog and still records gaps', (t) => {
  const work = createWork(t, 'empty.json');
  const before = catalogSnapshot(work.clone);
  const result = runGenerate(work);
  requireSuccess(result, 'empty generate step');
  assert.deepEqual(catalogSnapshot(work.clone), before);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.equal(record.jobId, 'try-gen');
  assert.deepEqual(record.generated, []);
  assert.ok(record.gaps.some((gap) => gap.entry === 'controls.shared.input'));
});

test('generate step refuses a missing complete-existing target with an Integrate fix', (t) => {
  const work = createWork(t, 'missing-existing.json');
  const result = runGenerate(work);
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /controls\.shared\.notInTheCatalog/iu);
  assert.match(`${result.stdout}${result.stderr}`, /fix Integrate(?:'s)? output/iu);
});

test('generate step places a new entry in the matching tier and first-segment file', (t) => {
  const work = createWork(t, 'new-entry.json');
  const result = runGenerate(work);
  requireSuccess(result, 'new-entry generate step');
  const controls = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  assert.deepEqual(controls.controls.shared.tryGenControl, {
    $extensions: {
      'app.caelos': {
        lifecycle: 'draft', draftedBy: 'try-gen', gapFill: 'reference',
      },
    },
  });
  for (const [name, source] of Object.entries(catalogSnapshot(work.clone))) {
    if (name === '02-controls.tokens.json') continue;
    assert.equal(source.includes('tryGenControl'), false, `${name} received the new controls entry`);
  }
});
