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

import { copyContractKit } from '../atelier-engine/steps/copy-contract-kit.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const CHECK_CONTRACT = path.join(REPO, 'scripts', 'check-contract.mjs');
const COPY_STEP = path.join(REPO, 'atelier-engine', 'steps', 'copy-contract-kit.mjs');
const KIT = path.join(REPO, 'atelier-engine', 'contract-kit');
// Resolved the way the suite finds its dependencies: through NODE_PATH too, which the commit hook
// sets when it runs the suite in a snapshot with no node_modules of its own.
const require = createRequire(import.meta.url);
const TSC = require.resolve('typescript/bin/tsc');
const ESBUILD = require.resolve('esbuild/bin/esbuild');
const FIXTURE_APP = path.join(HERE, 'fixtures', 'contract-app');
const GATE_FIXTURE = path.join(HERE, 'fixtures', 'gate-app');
const KIT_FILES = ['recorded.ts', 'index.ts'];

const temp = (prefix) => mkdtempSync(path.join(tmpdir(), prefix));

function fixtureApp({ kit = true } = {}) {
  const root = temp('contract-app-');
  cpSync(FIXTURE_APP, root, { recursive: true });
  const folder = path.join(root, 'lib', 'taskgraph-client');
  if (kit) copyContractKit({ contractFolder: folder });
  return { root, folder };
}

function checkContract(root, env = process.env) {
  return spawnSync(process.execPath, [CHECK_CONTRACT, root], { encoding: 'utf8', env });
}

function tsc(root) {
  return spawnSync(process.execPath, [TSC, '-p', root], { encoding: 'utf8' });
}

const edit = (file, change) => writeFileSync(file, change(readFileSync(file, 'utf8')));
const answer = (folder, name) => path.join(folder, 'answers', name);
const typesOf = (folder) => path.join(folder, 'types.ts');
const SHAPES = `export type P = { code: string };
export interface ContractError { code: string; message: string }
`;

test('a contract folder with three answers per call passes', () => {
  const { root } = fixtureApp();
  const proc = checkContract(root);
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stdout, /1 contract folder/);
});

test('a call missing its empty answer is refused, naming the call and the case', () => {
  const { root, folder } = fixtureApp();
  rmSync(answer(folder, 'listWorkItems.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /listWorkItems/);
  assert.match(proc.stderr, /empty/);
  assert.doesNotMatch(proc.stderr, /listProjects|getWorkItem/);
});

// Valid interface forms that text matching read wrongly: each hid a call with no answers.
test('a line comment containing /* does not hide the next call', () => {
  const { root, folder } = fixtureApp();
  edit(typesOf(folder), (text) => text.replace('/** Errors: unavailable, unknown_project */', '// recorded answers: answers/*'));
  rmSync(answer(folder, 'listWorkItems.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /call listWorkItems is missing its empty answer/);
});

test('comma-separated members are each read as a call', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(typesOf(folder), `${SHAPES}export interface Calls { listProjects(): Promise<P[]>, listWorkItems(project: string): Promise<P[]>, getWorkItem(id: string): Promise<P> }\n`);
  rmSync(answer(folder, 'getWorkItem.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /call getWorkItem is missing its empty answer/);
});

test('// inside a string literal type does not drop the rest of the interface', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(typesOf(folder), `${SHAPES}export interface Calls {
  listProjects(base?: "https://example.com"): Promise<P[]>;
  listWorkItems(project: string): Promise<P[]>;
  getWorkItem(id: string): Promise<P>;
}\n`);
  rmSync(answer(folder, 'getWorkItem.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /call getWorkItem is missing its empty answer/);
});

test('a return type on its own line reads the right call name', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(typesOf(folder), `${SHAPES}export interface Calls {
  listProjects(): Promise<P[]>;
  listWorkItems(project: string): Promise<P[]>;
  getWorkItem(id: string):
    Promise<P>;
}\n`);
  rmSync(answer(folder, 'getWorkItem.empty.json'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /call getWorkItem is missing its empty answer/);
  assert.doesNotMatch(proc.stderr, /call Promise/);
});

test('every declaration of Calls counts, because declarations merge', () => {
  const { root, folder } = fixtureApp();
  edit(typesOf(folder), (text) => `${text}\nexport interface Calls {\n  searchWorkItems(query: string): Promise<WorkItemSummary[]>;\n}\n`);
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /call searchWorkItems is missing its normal answer/);
});

test('Calls with an extends clause is refused, with the reason and the next step', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(typesOf(folder), `${SHAPES}interface Base { ping(): Promise<P> }\nexport interface Calls extends Base { listProjects(): Promise<P[]> }\n`);
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /extends/);
  assert.match(proc.stderr, /list every call in Calls itself/);
});

test('a Calls member the check cannot name is refused', () => {
  for (const member of ['[key: string]: Promise<P>;', '(): Promise<P>;', '[Symbol.iterator](): Promise<P>;']) {
    const { root, folder } = fixtureApp();
    writeFileSync(typesOf(folder), `${SHAPES}export interface Calls {\n  listProjects(): Promise<P[]>;\n  ${member}\n}\n`);
    const proc = checkContract(root);
    assert.equal(proc.status, 1, `${member}: ${proc.stdout}`);
    assert.match(proc.stderr, /cannot name/, member);
  }
});

test('types.ts with no Calls interface is refused', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(typesOf(folder), `${SHAPES}export type Calls = { listProjects(): Promise<P[]> };\n`);
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /interface Calls/);
});

test('an answer file the manifest does not import is refused, naming the file', () => {
  const { root, folder } = fixtureApp();
  edit(path.join(folder, 'answers.ts'), (text) => text.replace(/^import getWorkItemError.*\n/m, ''));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /getWorkItem\.error\.json/);
});

test('an answer file the manifest names only in a comment is refused', () => {
  const { root, folder } = fixtureApp();
  edit(path.join(folder, 'answers.ts'), (text) => text.replace(/^(import getWorkItemError.*)$/m, '// $1'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1, proc.stdout);
  assert.match(proc.stderr, /does not import answers\/getWorkItem\.error\.json/);
});

test('a manifest that imports the kit is refused', () => {
  for (const kitFile of ['recorded', 'index']) {
    const { root, folder } = fixtureApp({ kit: false });
    edit(path.join(folder, 'answers.ts'), (text) => `import type {} from "./${kitFile}.ts";\n${text}`);
    const proc = checkContract(root);
    assert.equal(proc.status, 1, proc.stdout);
    assert.match(proc.stderr, new RegExp(`must not import ${kitFile}`));
  }
});

test('a missing manifest is refused', () => {
  const { root, folder } = fixtureApp();
  rmSync(path.join(folder, 'answers.ts'));
  const proc = checkContract(root);
  assert.equal(proc.status, 1);
  assert.match(proc.stderr, /answers\.ts/);
});

test('a contract folder that cannot be read is a failure, not a skip', () => {
  const noTypes = fixtureApp();
  rmSync(typesOf(noTypes.folder));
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

test('when typescript cannot be loaded the check fails, it never passes', () => {
  const { root } = fixtureApp();
  const lonely = temp('lonely-checker-');
  const copy = path.join(lonely, 'check-contract.mjs');
  cpSync(CHECK_CONTRACT, copy);
  const env = { ...process.env };
  delete env.NODE_PATH;
  const proc = spawnSync(process.execPath, [copy, root], { encoding: 'utf8', env });
  assert.notEqual(proc.status, 0, proc.stdout);
  assert.match(proc.stderr, /cannot load typescript/);
  assert.doesNotMatch(proc.stdout, /checked/);
});

test('the contract folder type-checks before the kit is copied in', () => {
  const { root } = fixtureApp({ kit: false });
  const proc = tsc(root);
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
  assert.equal(checkContract(root).status, 0);
});

test('a wrong-typed answer fails the type check before the kit is copied in', () => {
  const { root, folder } = fixtureApp({ kit: false });
  writeFileSync(answer(folder, 'listProjects.normal.json'), '[{"code":"alpha","name":"Alpha","state":3}]\n');
  const proc = tsc(root);
  assert.notEqual(proc.status, 0, 'a wrong-typed answer must not type-check');
  assert.match(proc.stdout, /answers\.ts/);
  assert.match(proc.stdout, /TS2322/);
});

test('the fixture app type-checks with the copied kit', () => {
  const { root } = fixtureApp();
  const proc = tsc(root);
  assert.equal(proc.status, 0, proc.stdout + proc.stderr);
  assert.equal(checkContract(root).status, 0);
});

test('a wrong-typed answer fails the type check after the kit is copied in', () => {
  const { root, folder } = fixtureApp();
  writeFileSync(answer(folder, 'listProjects.normal.json'), '[{"code":"alpha","name":"Alpha","state":3}]\n');
  const proc = tsc(root);
  assert.notEqual(proc.status, 0, 'a wrong-typed answer must not type-check');
  assert.match(proc.stdout, /answers\.ts/);
  assert.match(proc.stdout, /TS2322/);
});

test('a manifest type loosened to unknown fails the type check at recorded.ts after the copy', () => {
  const { root, folder } = fixtureApp({ kit: false });
  edit(path.join(folder, 'answers.ts'), (text) => text.replace('normal: Result<K>; empty: Result<K>;', 'normal: unknown; empty: unknown;'));
  assert.equal(tsc(root).status, 0, 'too loose, so it type-checks alone');
  copyContractKit({ contractFolder: folder });
  const proc = tsc(root);
  assert.notEqual(proc.status, 0);
  assert.match(proc.stdout, /recorded\.ts/);
});

test('the recorded client answers normal by default, and the chosen case when told', async () => {
  const { folder } = fixtureApp();
  const out = temp('recorded-run-');
  const built = spawnSync(process.execPath, [
    ESBUILD, path.join(folder, 'recorded.ts'), '--bundle', '--format=esm', `--outfile=${out}/recorded.mjs`,
  ], { encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const { createRecordedClient } = await import(path.join(out, 'recorded.mjs'));
  assert.equal((await createRecordedClient().listProjects())[0].code, 'alpha');
  assert.deepEqual(await createRecordedClient({ case: 'empty' }).listProjects(), []);
  await assert.rejects(createRecordedClient({ case: 'error' }).getWorkItem('x'), { code: 'not_found' });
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

function workflowApp({ contract, app } = {}) {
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
  contract?.(folder);
  app?.(root);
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
  const proc = workflowInvocation(workflowApp({ contract: (folder) => rmSync(answer(folder, 'getWorkItem.empty.json')) }));
  assert.notEqual(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stderr, /getWorkItem/);
  assert.match(proc.stderr, /empty/);
});

// check-app must not let either part's failure hide behind the other's pass.
test('the workflow invocation fails when the gate fails and the contract passes', () => {
  const proc = workflowInvocation(workflowApp({
    app: (root) => writeFileSync(path.join(root, 'src', 'raw.css'), readFileSync(path.join(GATE_FIXTURE, 'src', 'raw.css.fixture'))),
  }));
  assert.notEqual(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stdout, /check-contract: 1 contract folder/);
});

test('the workflow invocation fails when both the gate and the contract fail', () => {
  const proc = workflowInvocation(workflowApp({
    contract: (folder) => rmSync(answer(folder, 'getWorkItem.empty.json')),
    app: (root) => writeFileSync(path.join(root, 'src', 'raw.css'), readFileSync(path.join(GATE_FIXTURE, 'src', 'raw.css.fixture'))),
  }));
  assert.notEqual(proc.status, 0, proc.stdout + proc.stderr);
  assert.match(proc.stderr, /getWorkItem/);
});
