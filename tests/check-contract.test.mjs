import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { copyContractKit } from '../engine/steps/copy-contract-kit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const CHECK_CONTRACT = path.join(REPO, 'scripts', 'check-contract.mjs');
const COPY_STEP = path.join(REPO, 'engine', 'steps', 'copy-contract-kit.mjs');
const KIT = path.join(REPO, 'engine', 'contract-kit');
// Resolved the way the suite finds its dependencies: through NODE_PATH too, which the commit hook
// sets when it runs the suite in a snapshot with no node_modules of its own.
const require = createRequire(import.meta.url);
const TSC = require.resolve('typescript/bin/tsc');
const ESBUILD = require.resolve('esbuild/bin/esbuild');
const FIXTURE_APP = path.join(HERE, 'fixtures', 'contract-app');
const GATE_FIXTURE = path.join(HERE, 'fixtures', 'gate-app');
const KIT_FILES = ['recorded.ts', 'index.ts'];

const temp = (prefix) => mkdtempSync(path.join(tmpdir(), prefix));

function fixtureApp() {
  const root = temp('contract-app-');
  cpSync(FIXTURE_APP, root, { recursive: true });
  const folder = path.join(root, 'lib', 'taskgraph-client');
  copyContractKit({ contractFolder: folder });
  return { root, folder };
}

function checkContract(root) {
  return spawnSync(process.execPath, [CHECK_CONTRACT, root], { encoding: 'utf8' });
}

function tsc(root) {
  return spawnSync(process.execPath, [TSC, '-p', root], { encoding: 'utf8' });
}

test('a contract folder with three answers per call passes', () => {
  const { root } = fixtureApp();
  const proc = checkContract(root);
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stdout, /1 contract folder/);
});

test('a call missing its empty answer is refused, naming the call and the case', () => {
  const { root, folder } = fixtureApp();
  rmSync(path.join(folder, 'answers', 'listWorkItems.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /listWorkItems/);
  assert.match(proc.stderr, /empty/);
  assert.doesNotMatch(proc.stderr, /listProjects|getWorkItem/);
});

test('an answer file the manifest does not import is refused, naming the file', () => {
  const { root, folder } = fixtureApp();
  const manifest = path.join(folder, 'answers', 'index.ts');
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(/^import getWorkItemError.*\n/m, ''));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /getWorkItem\.error\.json/);
});

test('a missing manifest is refused', () => {
  const { root, folder } = fixtureApp();
  rmSync(path.join(folder, 'answers', 'index.ts'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1);
  assert.match(proc.stderr, /answers\/index\.ts/);
});

test('a contract folder that cannot be read is a failure, not a skip', () => {
  const noTypes = fixtureApp();
  rmSync(path.join(noTypes.folder, 'types.ts'));
  const first = checkContract(noTypes.root);
  assert.equal(first.status, 1);
  assert.match(first.stderr, /types\.ts/);

  const noAnswers = fixtureApp();
  rmSync(path.join(noAnswers.folder, 'answers'), { recursive: true });
  const second = checkContract(noAnswers.root);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /answers/);
});

test('an app with no contract folders passes and says so', () => {
  const root = temp('no-contract-');
  mkdirSync(path.join(root, 'lib', 'old-client'), { recursive: true });
  writeFileSync(path.join(root, 'lib', 'old-client', 'types.ts'), 'export {};\n');
  const proc = checkContract(root);
  assert.equal(proc.status, 0, proc.stderr);
  assert.match(proc.stdout, /no contract folders/);
});

test('the fixture app type-checks with the copied kit', () => {
  const { root } = fixtureApp();
  const proc = tsc(root);
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
});

test('an answer with a field of the wrong type fails the fixture app type check', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(
    path.join(folder, 'answers', 'listProjects.normal.json'),
    '[{"code":"alpha","name":"Alpha","state":3}]\n',
  );
  const proc = tsc(root);
  assert.notEqual(proc.status, 0, 'a wrong-typed answer must not type-check');
  assert.match(proc.stdout, /answers\/index\.ts/);
  assert.match(proc.stdout, /TS2322/);
});

test('the recorded client answers normal by default, and the chosen case when told', async () => {
  const { folder } = fixtureApp();
  const out = temp('recorded-run-');
  for (const [entry, name] of [[path.join(folder, 'recorded.ts'), 'recorded'], [path.join(folder, 'answers', 'index.ts'), 'answers']]) {
    const built = spawnSync(process.execPath, [ESBUILD, entry, '--bundle', '--format=esm', `--outfile=${out}/${name}.mjs`], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
  }
  const { createRecordedClient } = await import(path.join(out, 'recorded.mjs'));
  const { answers } = await import(path.join(out, 'answers.mjs'));
  const normal = createRecordedClient(answers);
  assert.equal((await normal.listProjects())[0].code, 'alpha');
  assert.deepEqual(await createRecordedClient(answers, { case: 'empty' }).listProjects(), []);
  await assert.rejects(
    createRecordedClient(answers, { case: 'error' }).getWorkItem('x'),
    { code: 'not_found' },
  );
});

test('the check:app script runs check-contract', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['check:app'], /check-contract/);
});

test('the copy step writes both files byte-equal to the kit', () => {
  const folder = temp('copy-step-');
  const result = copyContractKit({ contractFolder: folder });
  assert.equal(result.files.length, 2);
  for (const name of KIT_FILES) {
    assert.deepEqual(readFileSync(path.join(folder, name)), readFileSync(path.join(KIT, name)));
  }
});

test('the copy step accepts an identical copy already present', () => {
  const folder = temp('copy-step-');
  copyContractKit({ contractFolder: folder });
  assert.doesNotThrow(() => copyContractKit({ contractFolder: folder }));
});

test('the copy step refuses a folder holding a different copy, naming the file', () => {
  for (const name of KIT_FILES) {
    const folder = temp('copy-step-');
    writeFileSync(path.join(folder, name), '// edited by hand\n');
    assert.throws(() => copyContractKit({ contractFolder: folder }), new RegExp(name.replace('.', '\\.')));
    assert.equal(readFileSync(path.join(folder, name), 'utf8'), '// edited by hand\n');
    const other = KIT_FILES.find((file) => file !== name);
    assert.equal(existsSync(path.join(folder, other)), false, 'a refusal writes nothing');
  }
});

test('the copy step runs as a chain step on a job folder and records what it copied', () => {
  const job = temp('copy-job-');
  const contract = temp('copy-contract-');
  const link = path.join(job, 'backend-contract');
  cpSync(contract, link, { recursive: true });
  const proc = spawnSync(process.execPath, [COPY_STEP, 'copy-contract-kit', '--job', job], { encoding: 'utf8' });
  assert.equal(proc.status, 0, proc.stderr);
  assert.deepEqual(readdirSync(link).sort(), [...KIT_FILES].sort());
  const record = JSON.parse(readFileSync(path.join(job, 'contract-kit.json'), 'utf8'));
  assert.deepEqual(record.files.map((file) => file.name).sort(), [...KIT_FILES].sort());
});

function workflowApp(mutate) {
  const root = temp('workflow-app-');
  const copy = (source, destination) => {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (entry.name === 'README.md') continue;
      const from = path.join(source, entry.name);
      if (entry.isDirectory()) copy(from, path.join(destination, entry.name));
      else if (entry.name.endsWith('.fixture')) {
        const to = path.join(destination, entry.name.slice(0, -'.fixture'.length));
        mkdirSync(path.dirname(to), { recursive: true });
        writeFileSync(to, readFileSync(from));
      }
    }
  };
  copy(GATE_FIXTURE, root);
  writeFileSync(path.join(root, 'src', 'raw.css'), '.raw { padding: var(--base-space-px-12); }\n.motion { transition: opacity var(--base-motion-duration-fast) var(--base-motion-easing-out); }\n');
  writeFileSync(path.join(root, 'src', 'required.tsx'), 'export const Required = () => <button type="button" className="motion">Save</button>;\n');
  writeFileSync(path.join(root, 'gate-baseline.json'), '{}\n');
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').stdout.trim();
  const folder = path.join(root, 'lib', 'taskgraph-client');
  cpSync(path.join(FIXTURE_APP, 'lib'), path.join(root, 'lib'), { recursive: true });
  copyContractKit({ contractFolder: folder });
  mutate?.(folder);
  return { root, base };
}

// The exact invocation the shared checks workflow uses.
function workflowInvocation({ root, base }) {
  return spawnSync('npm', ['--prefix', REPO, 'run', 'check:app', '--', '--base', base, root], { encoding: 'utf8' });
}

test('the workflow invocation passes an app with a complete contract folder', () => {
  const proc = workflowInvocation(workflowApp());
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stdout, /check-contract: 1 contract folder/);
});

test('the workflow invocation fails an app whose contract lacks an empty answer, naming the call', () => {
  const proc = workflowInvocation(workflowApp((folder) => {
    rmSync(path.join(folder, 'answers', 'getWorkItem.empty.json'));
  }));
  assert.notEqual(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stderr, /getWorkItem/);
  assert.match(proc.stderr, /empty/);
});
