import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { defaultDeployReader, finishJob } from '../atelier-engine/lib/finish.mjs';
import {
  captureEngineOutputHashes, recomputeCrossJobEvidence, storeEngineOutputHashes, writeJobEvidence,
} from '../atelier-engine/lib/evidence.mjs';
import { pinApp } from '../atelier-engine/steps/pin-app.mjs';
import { runCodexStep } from '../atelier-engine/adapters/codex.mjs';
import { runJob } from '../atelier-engine/lib/run.mjs';
import { runGapRepair } from '../scripts/gap-repair.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtureRoot = path.join(repository, 'tests', 'fixtures', 'engine-finish');
const refusedModels = JSON.parse(readFileSync(path.join(repository, 'atelier-engine', 'refused-models.json'), 'utf8')).models;
const outputHashesName = 'output-hashes.json';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function command(cwd, ...args) {
  return execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8' }).trim();
}

function commit(cwd, message) {
  command(cwd, 'git', 'add', '-A');
  command(cwd, 'git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', message);
  return command(cwd, 'git', 'rev-parse', 'HEAD');
}

function makeRepository(source, target, files = {}) {
  cpSync(source, target, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(target, file)), { recursive: true });
    writeFileSync(path.join(target, file), text);
  }
  command(target, 'git', 'init', '-q');
  return commit(target, 'fixture base');
}

function copyRunner(root) {
  cpSync(path.join(repository, 'atelier-engine'), path.join(root, 'atelier-engine'), { recursive: true });
  const counter = path.join('scripts', 'behaviour-check', 'count-handlers.mjs');
  cpSync(path.join(repository, counter), path.join(root, counter));
}

async function makeRunnerRepository(root) {
  const runnerRoot = path.join(root, 'runner');
  mkdirSync(runnerRoot);
  copyRunner(runnerRoot);
  command(runnerRoot, 'git', 'init', '-q');
  const head = commit(runnerRoot, 'runner fixture base');
  symlinkSync(path.join(repository, 'node_modules'), path.join(runnerRoot, 'node_modules'), 'dir');
  const module = await import(pathToFileURL(path.join(runnerRoot, 'atelier-engine', 'lib', 'run.mjs')).href);
  return { runJob: module.runJob, head };
}

function promoteRecord(signedAt = '2026-11-26T10:00:00.000Z', jobId = 'job-apply') {
  return {
    jobId, status: 'promoted', signedAt, signerWords: 'approved',
    promoted: [{ file: '02-controls.fixture.json', id: 'controls.button', gapFill: 'reference' }],
    skipped: [],
  };
}

function deployRecord(work, commit = work.appRun) {
  return { id: commit.slice(0, 7) };
}

function storeOutputHashes(work, snapshot = captureEngineOutputHashes(work.job.finish, work.jobFolder)) {
  writeFileSync(path.join(work.jobFolder, outputHashesName), `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}

// The enforcer gate's --json output, captured in the real shape. The base commit
// fails on the target (app/page.tsx, 2 errors); every later commit is the rebuilt
// app (target at 0). app/untouched.css keeps 3 errors throughout.
function fixtureGate(work) {
  const calls = [];
  const reports = {
    base: readJson(path.join(fixtureRoot, 'facts', 'gate-base.json')),
    merge: readJson(path.join(fixtureRoot, 'facts', 'gate-merge.json')),
  };
  return {
    calls,
    reports,
    async run({ folder, commit: target }) {
      assert.equal(folder, work.app);
      calls.push(target);
      return structuredClone(target === work.appBase ? reports.base : reports.merge);
    },
  };
}

function gateFinding(file, rule = 'radius', severity = 'error') {
  return { file, line: 1, idx: 1, rule, severity, message: `${rule} fixture finding` };
}

function withFindings(report, rows) {
  const findings = [...report.findings, ...rows];
  return { ...report, findings, errors: findings.filter((row) => row.severity === 'error').length };
}

function updateJob(work, patch) {
  Object.assign(work.job, patch);
  writeFileSync(path.join(work.jobFolder, 'job.json'), `${JSON.stringify(work.job, null, 2)}\n`);
}

// The app's files at its base commit. app/untouched.css is the file the fixture
// gate reports hold 3 errors against; `appFiles` adds more.
function makeWork(t, {
  signoff = true, chain = 'apply', id = 'job-apply', targets = ['app/page.tsx'], appFiles = {},
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-finish-'));
  const designSystem = path.join(root, 'design-system');
  const app = path.join(root, 'app');
  const jobFolder = path.join(root, 'job');
  const evidenceFolder = path.join(root, 'evidence');
  mkdirSync(jobFolder);
  mkdirSync(evidenceFolder);
  const designBase = makeRepository(path.join(fixtureRoot, 'design-system'), designSystem);
  // The run's design-system branch (finish.designSystem.head) is checked out, as
  // in a real run worktree, so the fixture's later design commits land on it.
  command(designSystem, 'git', 'checkout', '-q', '-b', 'job-apply-ds');
  const appBase = makeRepository(path.join(fixtureRoot, 'app'), app, {
    'app/untouched.css': '.untouched {\n  padding: 5px;\n}\n', ...appFiles,
  });
  // The engine's run: the target is rebuilt and its tolerance leaves the file.
  writeFileSync(path.join(app, 'app/page.tsx'), 'export default function Page() { return "rebuilt"; }\n');
  writeFileSync(path.join(app, 'gate-baseline.json'), `${JSON.stringify({ 'app/untouched.css': { spacing: 3 } }, null, 2)}\n`);
  const appRun = commit(app, 'engine rebuilds the target');
  for (const name of ['behaviour-results.json', 'gate-results.json', 'integrate.json', 'tier-zero-report.json']) {
    cpSync(path.join(fixtureRoot, 'facts', name), path.join(jobFolder, name));
  }
  if (signoff) writeFileSync(path.join(jobFolder, 'signoff.json'), `${JSON.stringify(promoteRecord(undefined, id), null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'events.jsonl'), `${JSON.stringify({
    seq: 1, kind: 'node.enter', run_id: 'fixture-run', node: 'craft', step: 'craft',
    ts: '2026-11-26T09:00:00.000Z', model: 'fixture-allowed-model', model_source: 'run-setting',
  })}\n`);
  const job = {
    id, chain, targets,
    finish: {
      evidenceFile: chain === 'expand' ? 'job-expand.json' : 'job-apply.json',
      designSystem: {
        folder: designSystem, repository: 'fixture/design-system', base: 'main', head: 'job-apply-ds',
        baseCommit: designBase,
        outputs: [
          { path: 'token_catalog/02-controls.fixture.json', tierFile: true },
          { path: 'generated/button.js' },
        ],
      },
      app: {
        folder: app, repository: 'fixture/app', base: 'main', head: 'job-apply-app',
        baseCommit: appBase, dependency: '@caelos/design-system',
        outputs: [
          { path: 'app/page.tsx' }, { path: 'package.json' }, { path: 'package-lock.json' },
          { path: 'gate-baseline.json' },
          { path: 'lib/taskgraph-client/recorded.ts' },
          { path: 'lib/taskgraph-client/index.ts' },
        ],
      },
      behaviourResults: 'behaviour-results.json', gateResults: 'gate-results.json',
      tierZeroReport: 'tier-zero-report.json',
    },
  };
  writeFileSync(path.join(jobFolder, 'job.json'), `${JSON.stringify(job, null, 2)}\n`);
  writeFileSync(path.join(jobFolder, 'chain.json'), `${JSON.stringify({
    chain, commit: designBase, steps: [{
      step: 'craft', kind: 'model', instructions: 'instructions.md', schema: 'schema.json',
      inputs: ['input.json'], outputs: ['output.json'], check: 'npm run check:catalog',
    }],
  }, null, 2)}\n`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const work = { root, designSystem, app, jobFolder, evidenceFolder, designBase, appBase, appRun, job };
  work.gate = fixtureGate(work);
  storeOutputHashes(work);
  return work;
}

function promoteFixture(work, message = 'promote fixture lifecycle') {
  const tierFile = path.join(work.designSystem, 'token_catalog', '02-controls.fixture.json');
  const tier = readJson(tierFile);
  tier.controls.button.$extensions['app.caelos'].lifecycle = 'promoted';
  tier.controls.button.$extensions['app.caelos'].draftedBy = work.job.id;
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  return commit(work.designSystem, message);
}

function passingState(work, designSystemMergeCommit, overrides = {}) {
  return {
    designSystemMergeCommit,
    appMergeCommit: work.appRun,
    designSystemCheckRunIds: [{ id: 101, conclusion: 'success' }],
    appCheckRunIds: [{ id: 202, conclusion: 'success' }],
    appMergedAt: '2026-11-26T12:00:00Z',
    ...overrides,
  };
}

function writeEvents(work, records) {
  writeFileSync(path.join(work.jobFolder, 'events.jsonl'), records.map((record, index) => JSON.stringify({
    seq: index + 1,
    kind: 'node.enter',
    run_id: 'fixture-run',
    node: record.node,
    ts: '2026-11-26T09:00:00.000Z',
    ...(record.model === undefined ? {} : {
      step: record.node, model: record.model, model_source: 'run-setting',
    }),
  })).join('\n') + (records.length ? '\n' : ''));
}

async function passingEvidence(work, { designCommit, appCommit = work.appRun, deploy } = {}) {
  const mergedDesign = designCommit || promoteFixture(work);
  return writeJobEvidence({
    jobFolder: work.jobFolder,
    evidenceFolder: work.evidenceFolder,
    snapshot: readJson(path.join(work.jobFolder, outputHashesName)),
    state: passingState(work, mergedDesign, { appMergeCommit: appCommit }),
    git: makeInterfaces(work).git,
    gateRunner: work.gate.run,
    deployRecord: deploy || deployRecord(work, appCommit),
  });
}

function writeJobShare(work, entries) {
  writeFileSync(path.join(work.evidenceFolder, work.job.finish.evidenceFile), `${JSON.stringify({
    names_not_reaching_tier_0: entries.length,
    names_not_reaching_tier_0_entries: entries,
  }, null, 2)}\n`);
}

function makeInterfaces(work) {
  const calls = [];
  const pullRequests = new Map();
  let nextNumber = 1;
  let deployRecord = null;
  const github = {
    async openPullRequest(input) {
      calls.push(['open', input.repository]);
      const pullRequest = { number: nextNumber++, repository: input.repository, mergeCommit: null, mergedAt: null };
      pullRequests.set(input.repository, pullRequest);
      return { number: pullRequest.number };
    },
    async getPullRequest({ repository: name }) {
      calls.push(['read', name]);
      return { ...pullRequests.get(name) };
    },
    async getCheckRuns({ repository: name }) {
      calls.push(['checks', name]);
      return name.endsWith('/app') ? [{ id: 202, conclusion: 'success' }] : [{ id: 101, conclusion: 'success' }];
    },
  };
  const git = {
    async push({ folder }) { calls.push(['push', folder]); },
    async changedFiles({ folder, baseCommit, commit: target }) {
      const output = command(folder, 'git', 'diff', '--name-only', baseCommit, target);
      return output ? output.split('\n') : [];
    },
    async readFileAt({ folder, commit: target, file }) {
      return execFileSync('git', ['show', `${target}:${file}`], { cwd: folder });
    },
    async listFilesAt({ folder, commit: target, directory }) {
      const output = command(folder, 'git', 'ls-tree', '-r', '--name-only', target, '--', directory);
      return output ? output.split('\n') : [];
    },
    async isAncestor({ folder, ancestor, commit: target }) {
      const resolved = spawnSync('git', ['rev-parse', '--verify', `${target}^{commit}`], {
        cwd: folder, encoding: 'utf8',
      });
      if (resolved.status !== 0) return false;
      return spawnSync('git', ['merge-base', '--is-ancestor', ancestor, resolved.stdout.trim()], {
        cwd: folder, encoding: 'utf8',
      }).status === 0;
    },
  };
  const pin = async (options) => pinApp({
    ...options,
    reinstall: async ({ appFolder }) => {
      calls.push(['reinstall', appFolder]);
      writeFileSync(path.join(appFolder, 'package-lock.json'), '{"name":"fixture-app","lockfileVersion":3,"pinned":true}\n');
    },
    git: {
      async commit({ appFolder }) {
        calls.push(['commit', appFolder]);
        return commit(appFolder, 'pin design system');
      },
    },
  });
  return {
    calls, pullRequests, github, git, pin, gateRunner: work.gate.run,
    deployReader: { async read() { calls.push(['deploy']); return deployRecord; } },
    setDeploy(value) { deployRecord = value; },
  };
}

async function advanceThroughPullRequests(work, interfaces, designMerge = () => promoteFixture(work, 'design merge')) {
  const options = { ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder };
  const first = await finishJob(options);
  const designPull = interfaces.pullRequests.get('fixture/design-system');
  designPull.mergeCommit = designMerge();
  designPull.mergedAt = '2026-11-26T11:00:00.000Z';
  const second = await finishJob(options);
  const appPull = interfaces.pullRequests.get('fixture/app');
  appPull.mergeCommit = command(work.app, 'git', 'rev-parse', 'HEAD');
  appPull.mergedAt = '2026-11-26T12:00:00.000Z';
  return { options, first, second, designPull, appPull };
}

test('criterion: finish refuses every pull request when no promote record exists', async (t) => {
  const work = makeWork(t, { signoff: false });
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, jobFolders: [work.jobFolder] }),
    /promote record/i,
  );
  assert.deepEqual(interfaces.calls.filter(([kind]) => kind === 'open'), []);
});

test('criterion: two pull requests open in order with the pin between them and the runner never merges', async (t) => {
  const work = makeWork(t);
  const interfaces = makeInterfaces(work);
  const { first, second } = await advanceThroughPullRequests(work, interfaces);
  assert.equal(first.status, 'waiting-design-system-merge');
  assert.equal(second.status, 'waiting-app-merge');
  const sequence = interfaces.calls.filter(([kind]) => ['open', 'reinstall', 'commit'].includes(kind));
  assert.deepEqual(sequence.map(([kind, target]) => [kind, path.basename(target)]), [
    ['open', 'design-system'], ['reinstall', 'app'], ['commit', 'app'], ['open', 'app'],
  ]);
  assert.equal(Object.hasOwn(interfaces.github, 'mergePullRequest'), false);
});

test('criterion: the job report carries every owned fact and reads deploy through the injected reader', async (t) => {
  const work = makeWork(t);
  const interfaces = makeInterfaces(work);
  const { options } = await advanceThroughPullRequests(work, interfaces);
  const appCommit = command(work.app, 'git', 'rev-parse', 'HEAD');
  interfaces.setDeploy(deployRecord(work, appCommit));
  const result = await finishJob(options);
  assert.equal(result.status, 'complete');
  const report = readJson(path.join(work.evidenceFolder, 'job-apply.json'));
  assert.deepEqual({
    job_passed: report.job_passed,
    behaviours_failed: report.behaviours_failed,
    backend_files_changed: report.backend_files_changed,
    engine_output_edited_after_run: report.engine_output_edited_after_run,
    design_system_merge_commit: report.design_system_merge_commit,
    app_merge_commit: report.app_merge_commit,
    design_system_check_run_ids: report.design_system_check_run_ids,
    app_check_run_ids: report.app_check_run_ids,
    deploy_record: report.deploy_record,
  }, {
    job_passed: true, behaviours_failed: 0, backend_files_changed: 0,
    engine_output_edited_after_run: false,
    design_system_merge_commit: command(work.designSystem, 'git', 'rev-parse', 'HEAD'),
    app_merge_commit: command(work.app, 'git', 'rev-parse', 'HEAD'),
    design_system_check_run_ids: [101], app_check_run_ids: [202], deploy_record: deployRecord(work, appCommit),
  });
  assert.ok(interfaces.calls.some(([kind]) => kind === 'deploy'));
});

test('criterion: an edited engine-written file is detected and fails the job', async (t) => {
  const work = makeWork(t);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  promoteFixture(work);
  writeFileSync(path.join(work.designSystem, 'generated/button.js'), 'export const button = "edited";\n');
  const designCommit = commit(work.designSystem, 'edit generated output');
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('criterion: an unpromoted draft keeps job_passed false', async (t) => {
  const work = makeWork(t);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, work.designBase),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.equal(report.job_passed, false);
});

test('criterion: lifecycle plus app package and lock rewrites are excluded from output editing', async (t) => {
  const work = makeWork(t);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const designCommit = promoteFixture(work, 'promote lifecycle');
  const packageFile = path.join(work.app, 'package.json');
  const pkg = readJson(packageFile);
  pkg.dependencies['@caelos/design-system'] = `git+https://example.invalid/design-system.git#${designCommit}`;
  writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(path.join(work.app, 'package-lock.json'), '{"pinned":true}\n');
  const appCommit = commit(work.app, 'pin package');
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(promoteRecord(), null, 2)}\n`);
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit, { appMergeCommit: appCommit }),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work, appCommit),
  });
  assert.equal(report.engine_output_edited_after_run, false);
  assert.equal(report.job_passed, true);
});

test('criterion: gate baseline is independently included in output editing', async (t) => {
  const work = makeWork(t);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const designCommit = promoteFixture(work);
  writeFileSync(path.join(work.app, 'gate-baseline.json'), '{"edited":true}\n');
  const appCommit = commit(work.app, 'edit gate baseline');
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit, { appMergeCommit: appCommit }),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work, appCommit),
  });
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('criterion: contract recorded and index files are included in output editing', async (t) => {
  const work = makeWork(t);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const designCommit = promoteFixture(work);
  writeFileSync(path.join(work.app, 'lib/taskgraph-client/recorded.ts'), 'export const recorded = "edited";\n');
  writeFileSync(path.join(work.app, 'lib/taskgraph-client/index.ts'), 'export const index = "edited";\n');
  const appCommit = commit(work.app, 'edit contract outputs');
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit, { appMergeCommit: appCommit }),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work, appCommit),
  });
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('criterion: a refused model recorded in events makes job_passed false', async (t) => {
  const work = makeWork(t);
  const event = readJson(path.join(fixtureRoot, 'refused-model-event.json'));
  writeFileSync(path.join(work.jobFolder, 'events.jsonl'), `${JSON.stringify(event)}\n`);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const designCommit = promoteFixture(work);
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.ok(refusedModels.includes(event.model));
  assert.equal(report.job_passed, false);
});

const [firstRefusedFamily, secondRefusedFamily] = refusedModels;
const refusedRecordedIds = [
  `x-${firstRefusedFamily.toLowerCase()}-4-5`,
  firstRefusedFamily,
  `${secondRefusedFamily.toLowerCase()}-1`,
  secondRefusedFamily.toUpperCase(),
  `${firstRefusedFamily.toLowerCase()}4`,
  `${firstRefusedFamily}4.5`,
  `${secondRefusedFamily.toLowerCase()}2`,
];

for (const [index, model] of refusedRecordedIds.entries()) {
  test(`E1: refused family variant ${index + 1} keeps job_passed false`, async (t) => {
    const work = makeWork(t);
    writeEvents(work, [{ node: 'craft', model }]);
    assert.equal((await passingEvidence(work)).job_passed, false);
  });
}

test('E1: family letters inside a longer token remain allowed', async (t) => {
  const work = makeWork(t);
  writeEvents(work, [{ node: 'craft', model: `pre${firstRefusedFamily.toLowerCase()}post-1` }]);
  assert.equal((await passingEvidence(work)).job_passed, true);
});

test('E2: a model step exit without a recorded model is named and fails the job', async (t) => {
  const work = makeWork(t);
  writeEvents(work, [{ node: 'craft' }]);
  const report = await passingEvidence(work);
  assert.deepEqual(report.model_steps_missing_records, ['craft']);
  assert.equal(report.job_passed, false);
});

test('E2: a missing event log names every unrecorded model step and fails the job', async (t) => {
  const work = makeWork(t);
  rmSync(path.join(work.jobFolder, 'events.jsonl'));
  const report = await passingEvidence(work);
  assert.deepEqual(report.model_steps_missing_records, ['craft']);
  assert.equal(report.job_passed, false);
});

test('E3: drafts are found in the merge catalog', async (t) => {
  const work = makeWork(t);
  const report = await passingEvidence(work, { designCommit: work.designBase });
  assert.equal(report.job_passed, false);
});

test('round 2: an undeclared tier catalog draft from this job fails finish', async (t) => {
  const work = makeWork(t);
  promoteFixture(work);
  const undeclared = 'token_catalog/03-undeclared.fixture.json';
  writeFileSync(path.join(work.designSystem, undeclared), `${JSON.stringify({
    patterns: {
      menu: {
        $extensions: {
          'app.caelos': { lifecycle: 'draft', draftedBy: work.job.id },
        },
      },
    },
  }, null, 2)}\n`);
  const designCommit = commit(work.designSystem, 'add undeclared tier draft');
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.job_passed, false);
  assert.deepEqual(report.draft_catalog_entries, [{ file: undeclared, id: 'patterns.menu' }]);
});

// A simulated Craft success still needs real, mutually consistent source evidence.
function seedCraft(work) {
  const fixture = path.join(repository, 'tests', 'fixtures', 'engine-try');
  cpSync(path.join(fixture, 'app-screen.tsx'), path.join(work.jobFolder, 'source-screen'));
  cpSync(path.join(fixture, 'behaviours.json'), path.join(work.jobFolder, 'behaviours.json'));
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), JSON.stringify({
    container: 'plain', arrangement: [{ region: 'main', needs: ['run'] }],
    needs: [{ id: 'run', role: 'button', what: 'Run button', purpose: 'Run action',
      states: [], parts: [], triggers: ['run-primary-action'] }],
  }));
}

test('E4: the runner stores output hashes immediately before entering finish', async (t) => {
  const work = makeWork(t);
  seedCraft(work);
  const runnerRepository = path.join(work.root, 'runner-repository');
  copyRunner(runnerRepository);
  symlinkSync(path.join(repository, 'node_modules'), path.join(runnerRepository, 'node_modules'), 'dir');
  cpSync(
    path.join(repository, 'scripts', 'check-recipes.mjs'),
    path.join(runnerRepository, 'scripts', 'check-recipes.mjs'),
  );
  command(runnerRepository, 'git', 'init', '-q');
  commit(runnerRepository, 'runner fixture base');
  const { runJob: runRunnerJob } = await import(
    pathToFileURL(path.join(runnerRepository, 'atelier-engine', 'lib', 'run.mjs')).href,
  );
  rmSync(path.join(work.jobFolder, outputHashesName));
  rmSync(path.join(work.jobFolder, 'events.jsonl'));
  rmSync(path.join(work.jobFolder, 'chain.json'));
  const job = readJson(path.join(work.jobFolder, 'job.json'));
  job.chain = 'apply';
  writeFileSync(path.join(work.jobFolder, 'job.json'), `${JSON.stringify(job, null, 2)}\n`);
  const result = runRunnerJob(work.jobFolder, {
    model: 'fixture-allowed-model',
    harnessCheck() {},
    catalogCheck() {},
    stepRunner({ row }) {
      if (row.step === 'count-handlers') {
        writeFileSync(path.join(work.designSystem, 'generated/button.js'), 'export const button = "run complete";\n');
      }
      if (row.step === 'finish') {
        assert.equal(existsSync(path.join(work.jobFolder, outputHashesName)), true);
        const pause = new Error('waiting for merge');
        pause.exitCode = 75;
        throw pause;
      }
      return row.kind === 'model' ? { model: 'fixture-allowed-model' } : {};
    },
  });
  assert.equal(result.complete, false);
  const stored = readJson(path.join(work.jobFolder, outputHashesName));
  assert.deepEqual(stored, captureEngineOutputHashes(work.job.finish, work.jobFolder));
  assert.ok(stored.job['wireframe.json'].hash, 'the snapshot covers the wireframe Craft wrote');
});

test('E4: an edit made after the run snapshot but before finish is detected', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.designSystem, 'generated/button.js'), 'export const button = "after run";\n');
  const designCommit = promoteFixture(work, 'edit after run and merge');
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder,
    evidenceFolder: work.evidenceFolder,
    snapshot: readJson(path.join(work.jobFolder, outputHashesName)),
    state: passingState(work, designCommit),
    git: makeInterfaces(work).git,
    gateRunner: work.gate.run,
    deployRecord: deployRecord(work),
  });
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('E4: a card that the run landed, and the files of its component, are engine output too', async (t) => {
  const work = makeWork(t);
  const card = 'recipes/controls.shared.landed.yaml';
  mkdirSync(path.join(work.designSystem, 'recipes'), { recursive: true });
  writeFileSync(path.join(work.designSystem, card), 'id: controls.shared.landed\n');
  commit(work.designSystem, 'the run lands a card');
  writeFileSync(path.join(work.jobFolder, 'generated-components.json'), JSON.stringify({ landed: [{ id: 'controls.shared.landed', files: [card] }] }));
  const snapshot = captureEngineOutputHashes(work.job.finish, work.jobFolder);
  assert.ok(snapshot.designSystem[card].hash);
  writeFileSync(path.join(work.designSystem, card), 'id: controls.shared.edited\n');
  const designCommit = promoteFixture(work, 'edit the card after the run and merge');
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot, state: passingState(work, designCommit),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.equal(report.engine_output_edited_after_run, true);
});

test('E4: finish reads the runner snapshot instead of recapturing edited outputs', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.designSystem, 'generated/button.js'), 'export const button = "between run and finish";\n');
  commit(work.designSystem, 'edit between run and finish');
  const interfaces = makeInterfaces(work);
  const { options } = await advanceThroughPullRequests(work, interfaces);
  const appCommit = command(work.app, 'git', 'rev-parse', 'HEAD');
  interfaces.setDeploy(deployRecord(work, appCommit));
  assert.equal((await finishJob(options)).status, 'failed');
  assert.equal(readJson(path.join(work.jobFolder, 'finish.json')).status, 'failed');
  const report = readJson(path.join(work.evidenceFolder, 'job-apply.json'));
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('a prior finish event cannot turn a failed or missing verdict into success on resume', (t) => {
  const work = makeWork(t);
  const row = readJson(path.join(repository, 'atelier-engine/chains/apply.chain.json')).steps.at(-1);
  writeFileSync(path.join(work.jobFolder, 'chain.json'), JSON.stringify({
    chain: work.job.chain, commit: work.designBase, steps: [row],
  }));
  const file = path.join(work.jobFolder, 'finish.json');
  function run(report) {
    writeFileSync(file, JSON.stringify({ status: 'complete', report }));
    return runJob(work.jobFolder, { stepRunner() {}, catalogCheck() {} });
  }
  assert.throws(() => run({ job_passed: false }), /no passing report/);
  assert.equal(run({ job_passed: true }).complete, true);
  assert.throws(() => run({ job_passed: false }), /no passing report/);
  assert.throws(() => run(), /no passing report/);
  assert.equal(run({ job_passed: true }).resumed, true);
});

test('design-only finish keeps the failed report and requires a clean retry', async (t) => {
  const work = makeWork(t, { chain: 'expand' });
  delete work.job.finish.app;
  writeFileSync(path.join(work.jobFolder, 'job.json'), JSON.stringify(work.job));
  storeOutputHashes(work);
  const interfaces = makeInterfaces(work);
  const options = { ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder };
  assert.equal((await finishJob(options)).status, 'waiting-design-system-merge');
  const pull = interfaces.pullRequests.get('fixture/design-system');
  pull.mergeCommit = work.designBase;
  const failed = await finishJob(options);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.report.job_passed, false);
  assert.equal(failed.report.draft_catalog_entries.length, 1);
  pull.mergeCommit = promoteFixture(work);
  assert.equal((await finishJob(options)).status, 'complete');
  assert.equal(readJson(path.join(work.jobFolder, 'finish.json')).report.job_passed, true);
});

test('round 2: the run-end output hash snapshot cannot be rewritten on resume', (t) => {
  const work = makeWork(t);
  const snapshotFile = path.join(work.jobFolder, outputHashesName);
  const original = readJson(snapshotFile);
  writeFileSync(path.join(work.designSystem, 'generated/button.js'), 'export const button = "edited after run";\n');
  assert.deepEqual(storeEngineOutputHashes(work.jobFolder, work.job.finish), original);
  assert.deepEqual(readJson(snapshotFile), original);
});

test('criterion: pin moves the dependency, reinstalls, and commits the app branch', async (t) => {
  const work = makeWork(t);
  const calls = [];
  const result = await pinApp({
    appFolder: work.app, designSystemCommit: '1234567890abcdef', dependency: '@caelos/design-system',
    reinstall: async () => calls.push('reinstall'),
    git: { async commit() { calls.push('commit'); return 'app-pin-commit'; } },
  });
  assert.match(readJson(path.join(work.app, 'package.json')).dependencies['@caelos/design-system'], /#1234567890abcdef$/);
  assert.deepEqual(calls, ['reinstall', 'commit']);
  assert.equal(result.commit, 'app-pin-commit');
});

test('criterion: pin and app pull request are refused without a design-system merge commit', async (t) => {
  const work = makeWork(t);
  const interfaces = makeInterfaces(work);
  await finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, jobFolders: [work.jobFolder] });
  const result = await finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, jobFolders: [work.jobFolder] });
  assert.equal(result.status, 'waiting-design-system-merge');
  assert.equal(interfaces.calls.some(([kind]) => kind === 'reinstall'), false);
  assert.equal(interfaces.calls.some(([kind, repo]) => kind === 'open' && repo === 'fixture/app'), false);
});

test('criterion: app pull request is refused before the injected pin deployment step has run', async (t) => {
  const work = makeWork(t);
  const interfaces = makeInterfaces(work);
  await finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, jobFolders: [work.jobFolder] });
  const designPull = interfaces.pullRequests.get('fixture/design-system');
  designPull.mergeCommit = work.designBase;
  designPull.mergedAt = '2026-11-26T11:00:00Z';
  const failingPin = async () => { throw new Error('pin deployment step has not run'); };
  await assert.rejects(
    finishJob({ ...interfaces, pin: failingPin, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, jobFolders: [work.jobFolder] }),
    /pin deployment step/,
  );
  assert.equal(interfaces.calls.some(([kind, repo]) => kind === 'open' && repo === 'fixture/app'), false);
});

test('B5: finish reads the gate and Expand tier-zero owners into system-faithful evidence', async (t) => {
  const first = makeWork(t);
  const second = makeWork(t, { chain: 'expand', id: 'job-expand' });
  promoteFixture(second);
  writeFileSync(path.join(first.jobFolder, 'gate-results.json'), JSON.stringify({
    errors: 0,
    namesNotReachingTier0: [{ name: '--app-local', file: 'app/page.css', line: 3, stopsAt: '7px' }],
  }));
  writeFileSync(path.join(second.jobFolder, 'tier-zero-report.json'), JSON.stringify({
    namesNotReachingTier0: [{
      name: 'controls.button', file: '02-controls.fixture.json', line: 0, stopsAt: '7px',
    }],
  }));
  writeFileSync(path.join(second.jobFolder, 'integrate.json'), '{"gaps":[{"entry":"invented.by.model","gapFill":"invented"}]}\n');
  writeJobShare(first, [{ name: '--app-local', file: 'app/page.css', line: 3, stopsAt: '7px' }]);
  writeFileSync(path.join(first.evidenceFolder, second.job.finish.evidenceFile), `${JSON.stringify({
    names_not_reaching_tier_0: 1,
    names_not_reaching_tier_0_entries: [{
      name: 'controls.button', file: '02-controls.fixture.json', line: 0, stopsAt: '7px',
    }],
  })}\n`);
  await recomputeCrossJobEvidence({ jobFolders: [first.jobFolder, second.jobFolder], evidenceFolder: first.evidenceFolder });
  assert.deepEqual(readJson(path.join(first.evidenceFolder, 'signoffs.json')).jobs.map(({ job }) => job), ['job-apply', 'job-expand']);
  assert.equal(readJson(path.join(first.evidenceFolder, 'signoffs.json')).jobs_with_more_than_one_signoff, 0);
  assert.equal(readJson(path.join(first.evidenceFolder, 'gaps.json')).gaps.length, 2);
  assert.equal(readJson(path.join(first.evidenceFolder, 'gaps.json')).gaps_not_listed_at_signoff, 0);
  const report = readJson(path.join(first.evidenceFolder, 'system-faithful.json'));
  assert.deepEqual(report.jobs, ['job-apply', 'job-expand']);
  assert.equal(report.names_not_reaching_tier_0, 2);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, [
    { job: 'job-apply', name: '--app-local', file: 'app/page.css', line: 3, stopsAt: '7px' },
    { job: 'job-expand', name: 'controls.button', file: '02-controls.fixture.json', line: 0, stopsAt: '7px' },
  ]);
  assert.deepEqual(report.names_not_reaching_tier_0_source, [
    { job: 'job-apply', owner: 'enforcer gate', file: 'gate-results.json' },
    { job: 'job-expand', owner: 'lock build', file: 'tier-zero-report.json' },
  ]);
});

test('system-faithful uses filtered per-job shares instead of raw gate output', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'gate-results.json'), JSON.stringify({
    errors: 0,
    namesNotReachingTier0: [{ name: '--kit-only', file: 'app/unchanged.css', line: 1, stopsAt: '13px' }],
  }));
  writeJobShare(work, []);
  await recomputeCrossJobEvidence({ jobFolders: [work.jobFolder], evidenceFolder: work.evidenceFolder });
  const report = readJson(path.join(work.evidenceFolder, 'system-faithful.json'));
  assert.equal(report.names_not_reaching_tier_0, 0);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, []);
});

for (const [label, count, entries] of [
  ['count 0 with one entry', 0, [{ name: '--local', file: 'app/page.tsx', line: 1, stopsAt: '7px' }]],
  ['count 1 with no entries', 1, []],
]) {
  test(`system-faithful refuses job evidence whose count disagrees with its entries (${label})`, async (t) => {
    const work = makeWork(t);
    writeFileSync(path.join(work.evidenceFolder, work.job.finish.evidenceFile), `${JSON.stringify({
      names_not_reaching_tier_0: count,
      names_not_reaching_tier_0_entries: entries,
    }, null, 2)}\n`);
    await assert.rejects(
      recomputeCrossJobEvidence({ jobFolders: [work.jobFolder], evidenceFolder: work.evidenceFolder }),
      /job-apply evidence job-apply\.json tier-zero count does not match its entries/,
    );
    assert.equal(existsSync(path.join(work.evidenceFolder, 'system-faithful.json')), false);
  });
}

test('system-faithful refuses a signed-off job whose evidence is not written yet, naming the job and the file', async (t) => {
  const work = makeWork(t);
  await assert.rejects(
    recomputeCrossJobEvidence({ jobFolders: [work.jobFolder], evidenceFolder: work.evidenceFolder }),
    (error) => {
      assert.match(error.message, /job-apply.*job-apply\.json.*not been written yet/);
      assert.doesNotMatch(error.message, /ENOENT/);
      return true;
    },
  );
});

test('tier-zero owner: an entry in an unchanged app file has an empty job share', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'gate-results.json'), JSON.stringify({
    errors: 0,
    namesNotReachingTier0: [{ name: '--local', file: 'app/globals.css', line: 1, stopsAt: '7px' }],
  }));
  writeFileSync(path.join(work.app, 'app/page.tsx'), 'export default function Page() { return "changed"; }\n');
  const appCommit = commit(work.app, 'change app output');
  storeOutputHashes(work);
  const report = await passingEvidence(work, { appCommit });
  assert.equal(report.names_not_reaching_tier_0, 0);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, []);
  assert.equal(report.job_passed, true);
});

test('tier-zero owner: an entry in a changed app file makes job_passed false', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'gate-results.json'), JSON.stringify({
    errors: 0,
    namesNotReachingTier0: [{ name: '--local', file: 'app/page.tsx', line: 1, stopsAt: '7px' }],
  }));
  writeFileSync(path.join(work.app, 'app/page.tsx'), 'export default function Page() { return "changed"; }\n');
  const appCommit = commit(work.app, 'change app output');
  storeOutputHashes(work);
  const report = await passingEvidence(work, { appCommit });
  assert.equal(report.names_not_reaching_tier_0, 1);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, [
    { name: '--local', file: 'app/page.tsx', line: 1, stopsAt: '7px' },
  ]);
  assert.equal(report.job_passed, false);
});

test('tier-zero owner: an Expand report entry outside the signoff has an empty share', async (t) => {
  const work = makeWork(t, { chain: 'expand', id: 'job-expand' });
  writeFileSync(path.join(work.jobFolder, 'tier-zero-report.json'), JSON.stringify({
    namesNotReachingTier0: [{
      name: 'controls.shared.local', file: '02-controls.tokens.json', line: 0, stopsAt: '7px',
    }],
  }));
  const designCommit = promoteFixture(work);
  storeOutputHashes(work);
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.names_not_reaching_tier_0, 0);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, []);
  assert.equal(report.job_passed, true);
});

test('tier-zero owner: an Expand report entry in the signoff makes job_passed false', async (t) => {
  const work = makeWork(t, { chain: 'expand', id: 'job-expand' });
  writeFileSync(path.join(work.jobFolder, 'tier-zero-report.json'), JSON.stringify({
    namesNotReachingTier0: [{
      name: 'controls.button', file: '02-controls.fixture.json', line: 0, stopsAt: '7px',
    }],
  }));
  const report = await passingEvidence(work);
  assert.equal(report.names_not_reaching_tier_0, 1);
  assert.deepEqual(report.names_not_reaching_tier_0_entries, [{
    name: 'controls.button', file: '02-controls.fixture.json', line: 0, stopsAt: '7px',
  }]);
  assert.equal(report.job_passed, false);
});

test('tier-zero owner: a missing Expand report throws with the job and file', async (t) => {
  const work = makeWork(t, { chain: 'expand', id: 'job-expand' });
  rmSync(path.join(work.jobFolder, 'tier-zero-report.json'));
  await assert.rejects(
    recomputeCrossJobEvidence({ jobFolders: [work.jobFolder], evidenceFolder: work.evidenceFolder }),
    /job-expand.*tier-zero-report\.json.*cannot be read/,
  );
});

test('attack: a gate owner without the tier-zero array is refused with the job and file', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'gate-results.json'), '{"errors":0}\n');
  await assert.rejects(
    recomputeCrossJobEvidence({ jobFolders: [work.jobFolder], evidenceFolder: work.evidenceFolder }),
    /job-apply.*gate-results\.json.*no namesNotReachingTier0 array/,
  );
});

test('B6: a stale or unrelated deploy id fails the job', async (t) => {
  const work = makeWork(t);
  const report = await passingEvidence(work, { deploy: { id: work.designBase.slice(0, 7) } });
  assert.equal(report.deploy_matches_app_merge, false);
  assert.equal(report.job_passed, false);
});

test('B6: a deploy commit descended from the app merge commit is accepted', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.app, 'app/page.tsx'), 'export default function Page() { return "deployed"; }\n');
  const deployedCommit = commit(work.app, 'deploy descendant');
  const report = await passingEvidence(work, {
    appCommit: work.appRun,
    deploy: { id: deployedCommit.slice(0, 7) },
  });
  assert.equal(report.deploy_matches_app_merge, true);
  assert.equal(report.job_passed, true);
});

test('B7: CLI aggregates every explicit job with non-zero cross-job counts', (t) => {
  const first = makeWork(t);
  const second = makeWork(t, { chain: 'expand', id: 'job-expand' });
  promoteFixture(second);
  writeFileSync(path.join(first.jobFolder, 'signoff-extra.json'), `${JSON.stringify(promoteRecord(undefined, first.job.id), null, 2)}\n`);
  writeFileSync(path.join(second.jobFolder, 'signoff.json'), `${JSON.stringify({
    ...promoteRecord(undefined, second.job.id), promoted: [],
  }, null, 2)}\n`);
  writeJobShare(first, []);
  writeFileSync(path.join(first.evidenceFolder, second.job.finish.evidenceFile), '{"names_not_reaching_tier_0":0,"names_not_reaching_tier_0_entries":[]}\n');
  const result = spawnSync(process.execPath, [
    path.join(repository, 'atelier-engine', 'cli.mjs'), 'evidence',
    '--job', first.jobFolder, '--job', second.jobFolder, '--evidence', first.evidenceFolder,
  ], { cwd: repository, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readJson(path.join(first.evidenceFolder, 'signoffs.json')).jobs_with_more_than_one_signoff, 1);
  assert.equal(readJson(path.join(first.evidenceFolder, 'gaps.json')).gaps_not_listed_at_signoff, 1);
});

test('B7: CLI discovers every job beneath a jobs root', (t) => {
  const first = makeWork(t);
  const second = makeWork(t, { chain: 'expand', id: 'job-expand' });
  const jobsRoot = path.join(first.root, 'jobs');
  mkdirSync(jobsRoot);
  cpSync(first.jobFolder, path.join(jobsRoot, 'apply'), { recursive: true });
  cpSync(second.jobFolder, path.join(jobsRoot, 'expand'), { recursive: true });
  writeJobShare(first, []);
  writeFileSync(path.join(first.evidenceFolder, second.job.finish.evidenceFile), '{"names_not_reaching_tier_0":0,"names_not_reaching_tier_0_entries":[]}\n');
  const result = spawnSync(process.execPath, [
    path.join(repository, 'atelier-engine', 'cli.mjs'), 'evidence',
    '--jobs-root', jobsRoot, '--evidence', first.evidenceFolder,
  ], { cwd: repository, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    readJson(path.join(first.evidenceFolder, 'signoffs.json')).jobs.map(({ job }) => job),
    ['job-apply', 'job-expand'],
  );
});

test('round 2: finish recomputes all cross-job files from every sibling job', async (t) => {
  const first = makeWork(t);
  const second = makeWork(t, { chain: 'expand', id: 'job-expand' });
  promoteFixture(second);
  cpSync(second.jobFolder, path.join(first.root, 'job-expand'), { recursive: true });
  writeFileSync(path.join(first.evidenceFolder, second.job.finish.evidenceFile), '{"names_not_reaching_tier_0":0,"names_not_reaching_tier_0_entries":[]}\n');
  const interfaces = makeInterfaces(first);
  const { options, appPull } = await advanceThroughPullRequests(first, interfaces);
  interfaces.setDeploy(deployRecord(first, appPull.mergeCommit));
  const result = await finishJob(options);
  assert.equal(result.status, 'complete');
  assert.deepEqual(
    readJson(path.join(first.evidenceFolder, 'signoffs.json')).jobs.map(({ job }) => job),
    ['job-apply', 'job-expand'],
  );
  assert.deepEqual(
    [...new Set(readJson(path.join(first.evidenceFolder, 'gaps.json')).gaps.map(({ job }) => job))],
    ['job-apply', 'job-expand'],
  );
  assert.deepEqual(
    readJson(path.join(first.evidenceFolder, 'system-faithful.json')).jobs,
    ['job-apply', 'job-expand'],
  );
});

for (const [label, output] of [['empty', ''], ['malformed', 'not-a-commit']]) {
  test(`deploy reader: ${label} output is rejected`, async (t) => {
    const original = process.env.CAELOS_DEPLOY_ID_COMMAND;
    process.env.CAELOS_DEPLOY_ID_COMMAND = JSON.stringify([process.execPath, '-e', `process.stdout.write(${JSON.stringify(output)})`]);
    t.after(() => {
      if (original === undefined) delete process.env.CAELOS_DEPLOY_ID_COMMAND;
      else process.env.CAELOS_DEPLOY_ID_COMMAND = original;
    });
    await assert.rejects(defaultDeployReader.read(), /short hexadecimal commit id/);
  });
}

test('round 2: finish waits for a matching deploy before writing evidence and resumes afterward', async (t) => {
  const work = makeWork(t);
  const interfaces = makeInterfaces(work);
  const { options, appPull } = await advanceThroughPullRequests(work, interfaces);
  assert.equal((await finishJob(options)).status, 'waiting-deploy');
  interfaces.setDeploy({ id: work.designBase.slice(0, 7) });
  assert.equal((await finishJob(options)).status, 'waiting-deploy');
  assert.equal(existsSync(path.join(work.evidenceFolder, 'job-apply.json')), false);
  assert.equal(Object.hasOwn(readJson(path.join(work.jobFolder, 'finish.json')), 'report'), false);
  interfaces.setDeploy(deployRecord(work, appPull.mergeCommit));
  const resumed = await finishJob(options);
  assert.equal(resumed.status, 'complete');
  assert.equal(readJson(path.join(work.evidenceFolder, 'job-apply.json')).job_passed, true);
});

test('attack: a promote record dated after the app merge yields job_passed false', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(promoteRecord('2026-11-27T00:00:00Z'), null, 2)}\n`);
  const snapshot = captureEngineOutputHashes(work.job.finish);
  const designCommit = promoteFixture(work);
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot,
    state: passingState(work, designCommit),
    git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.equal(report.job_passed, false);
});

test('model record: the run setting is written before the model step and ignores stream content', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-model-record-'));
  const source = path.join(root, 'source');
  const jobFolder = path.join(root, 'job');
  mkdirSync(source);
  mkdirSync(jobFolder);
  cpSync(path.join(repository, 'tests', 'fixtures', 'engine-adapter', 'instructions.md'), path.join(source, 'instructions.md'));
  cpSync(path.join(repository, 'tests', 'fixtures', 'engine-adapter', 'output.schema.json'), path.join(source, 'output.schema.json'));
  const harness = path.join(root, 'codex');
  cpSync(path.join(fixtureRoot, 'stub-codex.mjs'), harness);
  chmodSync(harness, 0o755);
  command(source, 'git', 'init', '-q');
  const base = commit(source, 'model fixture base');
  const expectedModel = 'fixture-run-model';
  const runner = await makeRunnerRepository(root);
  let observedBeforeStep = false;
  writeFileSync(path.join(jobFolder, 'input.json'), '{}\n');
  writeFileSync(path.join(jobFolder, 'job.json'), '{"chain":"fixture-model-record"}\n');
  writeFileSync(path.join(jobFolder, 'chain.json'), `${JSON.stringify({
    chain: 'fixture-model-record', commit: base, steps: [{
      step: 'model', kind: 'model', instructions: 'instructions.md',
      schema: 'output.schema.json', inputs: ['input.json'], outputs: ['result.json'],
      check: 'npm run check:catalog',
    }],
  }, null, 2)}\n`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = runner.runJob(jobFolder, {
    model: expectedModel,
    harnessCheck() {},
    stepRunner({ row }) {
      const beforeStep = readFileSync(path.join(jobFolder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      observedBeforeStep = beforeStep.some(({ kind, step, model, model_source: source }) => (
        kind === 'node.enter' && step === row.step && model === expectedModel && source === 'run-setting'
      ));
      return runCodexStep({
        gitRoot: source, baseCommit: base, jobFolder, step: row, command: harness,
        model: expectedModel,
      });
    },
    catalogCheck() {},
  });
  assert.equal(result.complete, true);
  assert.equal(observedBeforeStep, true);
  const events = readFileSync(path.join(jobFolder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const record = events.find(({ kind }) => kind === 'node.enter');
  assert.deepEqual(
    { step: record.step, model: record.model, model_source: record.model_source, base: record.base },
    { step: 'model', model: expectedModel, model_source: 'run-setting', base: runner.head },
  );
});

test('runner refuses a model chain with no run setting before writing events', (t) => {
  const work = makeWork(t);
  rmSync(path.join(work.jobFolder, 'events.jsonl'));
  assert.throws(
    () => runJob(work.jobFolder, { harnessCheck() {}, catalogCheck() {}, stepRunner() {} }),
    /--model.*CAELOS_STEP_MODEL/,
  );
  assert.equal(existsSync(path.join(work.jobFolder, 'events.jsonl')), false);
});

test('runner uses CAELOS_STEP_MODEL when the CLI run setting is absent', async (t) => {
  const work = makeWork(t);
  seedCraft(work);
  const runner = await makeRunnerRepository(work.root);
  rmSync(path.join(work.jobFolder, 'events.jsonl'));
  const previous = process.env.CAELOS_STEP_MODEL;
  process.env.CAELOS_STEP_MODEL = 'fixture-env-model';
  t.after(() => {
    if (previous === undefined) delete process.env.CAELOS_STEP_MODEL;
    else process.env.CAELOS_STEP_MODEL = previous;
  });
  assert.equal(runner.runJob(work.jobFolder, {
    harnessCheck() {}, catalogCheck() {}, stepRunner() {},
  }).complete, true);
  const events = readFileSync(path.join(work.jobFolder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const record = events.find(({ kind }) => kind === 'node.enter');
  assert.equal(record.model, 'fixture-env-model');
  assert.equal(record.base, runner.head);
});

test('runner refuses a refused run setting before the harness or step can run', (t) => {
  const work = makeWork(t);
  rmSync(path.join(work.jobFolder, 'events.jsonl'));
  let started = false;
  assert.throws(() => runJob(work.jobFolder, {
    model: refusedModels[0],
    harnessCheck() { started = true; },
    catalogCheck() {},
    stepRunner() { started = true; },
  }), /refused model/i);
  assert.equal(started, false);
  assert.equal(existsSync(path.join(work.jobFolder, 'events.jsonl')), false);
});

test('finish skips a sibling without finish and writes the complete evidence set', async (t) => {
  const work = makeWork(t);
  const sibling = path.join(work.root, 'unfinished');
  mkdirSync(sibling);
  writeFileSync(path.join(sibling, 'job.json'), '{"id":"job-unfinished","chain":"apply"}\n');
  const interfaces = makeInterfaces(work);
  const { options, appPull } = await advanceThroughPullRequests(work, interfaces);
  interfaces.setDeploy(deployRecord(work, appPull.mergeCommit));
  assert.equal((await finishJob(options)).status, 'complete');
  for (const name of ['job-apply.json', 'signoffs.json', 'gaps.json', 'system-faithful.json']) {
    assert.equal(existsSync(path.join(work.evidenceFolder, name)), true);
  }
  for (const name of ['signoffs.json', 'gaps.json', 'system-faithful.json']) {
    assert.deepEqual(readJson(path.join(work.evidenceFolder, name)).skipped_jobs, [
      { job: 'job-unfinished', reason: 'job has not reached finish' },
    ]);
  }
});

test('finish writes no evidence file when a sibling read fails', async (t) => {
  const work = makeWork(t);
  const sibling = path.join(work.root, 'broken');
  mkdirSync(sibling);
  writeFileSync(path.join(sibling, 'job.json'), '{not json}\n');
  const interfaces = makeInterfaces(work);
  const { options, appPull } = await advanceThroughPullRequests(work, interfaces);
  interfaces.setDeploy(deployRecord(work, appPull.mergeCommit));
  await assert.rejects(finishJob(options), /job\.json is not valid JSON/);
  for (const name of ['job-apply.json', 'signoffs.json', 'gaps.json', 'system-faithful.json']) {
    assert.equal(existsSync(path.join(work.evidenceFolder, name)), false);
  }
});

test('runner wiring: a paused finish step is resumed instead of recorded as complete', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-finish-pause-'));
  const runnerRepository = path.join(root, 'repository');
  const jobFolder = path.join(root, 'job');
  const bin = path.join(root, 'bin');
  copyRunner(runnerRepository);
  symlinkSync(path.join(repository, 'node_modules'), path.join(runnerRepository, 'node_modules'), 'dir');
  cpSync(
    path.join(repository, 'scripts', 'check-recipes.mjs'),
    path.join(runnerRepository, 'scripts', 'check-recipes.mjs'),
  );
  mkdirSync(path.join(runnerRepository, 'tests', 'fixtures', 'engine-finish'), { recursive: true });
  cpSync(
    path.join(fixtureRoot, 'pause-step.mjs'),
    path.join(runnerRepository, 'tests', 'fixtures', 'engine-finish', 'pause-step.mjs'),
  );
  mkdirSync(jobFolder);
  mkdirSync(bin);
  const npm = path.join(bin, 'npm');
  writeFileSync(npm, '#!/bin/sh\nexit 0\n');
  chmodSync(npm, 0o755);
  writeFileSync(path.join(runnerRepository, 'atelier-engine', 'chains', 'fixture-finish-pause.chain.json'), `${JSON.stringify({
    chain: 'fixture-finish-pause', steps: [{
      step: 'finish', kind: 'script', script: 'tests/fixtures/engine-finish/pause-step.mjs',
      inputs: ['job.json'], outputs: ['finish.json'], check: 'npm run check:catalog',
    }],
  }, null, 2)}\n`);
  command(runnerRepository, 'git', 'init', '-q');
  const base = commit(runnerRepository, 'runner fixture base');
  writeFileSync(path.join(jobFolder, 'job.json'), '{"chain":"fixture-finish-pause"}\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const invoke = () => spawnSync(
    process.execPath, [path.join(runnerRepository, 'atelier-engine', 'cli.mjs'), 'run', '--job', jobFolder],
    { cwd: runnerRepository, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } },
  );
  const first = invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(readJson(path.join(jobFolder, 'chain.json')).commit, base);
  const second = invoke();
  assert.equal(second.status, 0, second.stderr);
  const events = readFileSync(path.join(jobFolder, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.filter(({ kind }) => kind === 'run.pause').length, 2);
  assert.equal(events.some(({ kind }) => kind === 'node.exit'), false);
});

// CLS-163: the proof is fail, then pass (Daniel, 2026-12-15, apply_pass_rule).
// Before the run each target fails the gate on the app base commit; after it,
// every touched file and every target reads 0 and the app total is lower.

test('fail-then-pass: the report records the gate before the run on the app base commit and after it at the merge', async (t) => {
  const work = makeWork(t);
  const report = await passingEvidence(work);
  assert.deepEqual(work.gate.calls, [work.appBase, work.appRun]);
  assert.deepEqual({
    targets_before: report.targets_before,
    targets_after: report.targets_after,
    app_total_before: report.app_total_before,
    app_total_after: report.app_total_after,
    app_tolerated_before: report.app_tolerated_before,
    app_tolerated_after: report.app_tolerated_after,
    run_valid: report.run_valid,
    refusals: report.refusals,
    job_passed: report.job_passed,
  }, {
    targets_before: { 'app/page.tsx': 2 },
    targets_after: { 'app/page.tsx': 0, 'gate-baseline.json': 0 },
    app_total_before: 5,
    app_total_after: 3,
    app_tolerated_before: 5,
    app_tolerated_after: 3,
    run_valid: true,
    refusals: [],
    job_passed: true,
  });
  assert.equal(Object.hasOwn(report.targets_after, 'app/untouched.css'), false, 'findings in an untouched file do not fail the job');
});

test('fail-then-pass: a target that already passes before the run makes the run invalid', async (t) => {
  const work = makeWork(t, { targets: ['app/page.tsx', 'app/clean.css'], appFiles: { 'app/clean.css': '.clean {}\n' } });
  const report = await passingEvidence(work);
  assert.deepEqual(report.targets_before, { 'app/page.tsx': 2, 'app/clean.css': 0 });
  assert.equal(report.run_valid, false);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /app\/clean\.css.*0 findings before the run/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: a job that declares no targets is invalid', async (t) => {
  const work = makeWork(t, { targets: null });
  const report = await passingEvidence(work);
  assert.equal(report.run_valid, false);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /declares no target files.*ae try with --target/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: a target with findings after the run fails the job, named with its count', async (t) => {
  const work = makeWork(t);
  work.gate.reports.merge = withFindings(work.gate.reports.merge, [gateFinding('app/page.tsx')]);
  const report = await passingEvidence(work);
  assert.equal(report.targets_after['app/page.tsx'], 1);
  assert.equal(report.run_valid, true);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /app\/page\.tsx has 1 finding after the run/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: a touched file outside the targets with findings after the run fails the job', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.app, 'app/extra.css'), '.extra { padding: 5px; }\n');
  const appCommit = commit(work.app, 'touch a second file');
  work.gate.reports.merge = withFindings(work.gate.reports.merge, [gateFinding('app/extra.css', 'spacing')]);
  const report = await passingEvidence(work, { appCommit });
  assert.equal(report.targets_after['app/extra.css'], 1);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /app\/extra\.css has 1 finding after the run/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: a declared target the job did not touch must still read 0 after the run', async (t) => {
  const work = makeWork(t, { targets: ['app/page.tsx', 'app/untouched.css'] });
  const report = await passingEvidence(work);
  assert.equal(report.run_valid, true);
  assert.equal(report.targets_after['app/untouched.css'], 3);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /app\/untouched\.css has 3 findings after the run/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: an app total that is not lower than before fails the job', async (t) => {
  const work = makeWork(t);
  work.gate.reports.merge = withFindings(work.gate.reports.merge, [gateFinding('(project)', 'kit'), gateFinding('(project)', 'kit')]);
  const report = await passingEvidence(work);
  assert.deepEqual([report.app_total_before, report.app_total_after], [5, 5]);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /app total 5 after the run is not lower than 5 before/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: a tolerance file whose total rises fails the job', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.app, 'gate-baseline.json'), `${JSON.stringify({ 'app/untouched.css': { spacing: 6 } }, null, 2)}\n`);
  const appCommit = commit(work.app, 'raise a tolerance');
  storeOutputHashes(work);
  const report = await passingEvidence(work, { appCommit });
  assert.equal(report.engine_output_edited_after_run, false);
  assert.deepEqual([report.app_tolerated_before, report.app_tolerated_after], [5, 6]);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /gate-baseline\.json.*rose from 5 to 6/.test(line)), report.refusals.join('\n'));
});

// A target the run deletes reads 0 at the merge only because it is gone.
// app/legacy.css fails the gate at the base and sits outside the job's declared
// outputs, as in a real try job (its outputs leave a deleted file out), so only
// the proof can catch it.
function legacyTargetWork(t) {
  const work = makeWork(t, {
    targets: ['app/page.tsx', 'app/legacy.css'], appFiles: { 'app/legacy.css': '.legacy {\n  border-radius: 7px;\n}\n' },
  });
  work.gate.reports.base = withFindings(work.gate.reports.base, [gateFinding('app/legacy.css')]);
  return work;
}

const deletedTarget = (file, appCommit) => `target ${file} was deleted; fail-then-pass needs the file to exist and read 0 (absent at app merge ${appCommit.slice(0, 7)})`;

test('fail-then-pass: a target the run deletes refuses the job, naming the file', async (t) => {
  const work = legacyTargetWork(t);
  rmSync(path.join(work.app, 'app/legacy.css'));
  const appCommit = commit(work.app, 'the run deletes a target');
  const report = await passingEvidence(work, { appCommit });
  assert.deepEqual(report.targets_before, { 'app/page.tsx': 2, 'app/legacy.css': 1 });
  assert.equal(report.run_valid, true);
  assert.equal(report.engine_output_edited_after_run, false);
  assert.deepEqual({ job_passed: report.job_passed, targets_after: report.targets_after, refusals: report.refusals }, {
    job_passed: false,
    targets_after: { 'app/page.tsx': 0, 'app/legacy.css': null, 'gate-baseline.json': 0 },
    refusals: [deletedTarget('app/legacy.css', appCommit)],
  });
});

test('fail-then-pass: a target the run renames refuses the job too', async (t) => {
  const work = legacyTargetWork(t);
  command(work.app, 'git', 'mv', 'app/legacy.css', 'app/sheet.css');
  const appCommit = commit(work.app, 'the run renames a target');
  const report = await passingEvidence(work, { appCommit });
  assert.deepEqual({ job_passed: report.job_passed, targets_after: report.targets_after, refusals: report.refusals }, {
    job_passed: false,
    targets_after: { 'app/page.tsx': 0, 'app/legacy.css': null, 'app/sheet.css': 0, 'gate-baseline.json': 0 },
    refusals: [deletedTarget('app/legacy.css', appCommit)],
  });
});

test('fail-then-pass binds apply-try jobs as well', async (t) => {
  const work = makeWork(t, { chain: 'apply-try', targets: null });
  const report = await passingEvidence(work);
  assert.equal(report.run_valid, false);
  assert.equal(report.job_passed, false);
});

test('an Assemble job keeps the changed-file gate and needs no targets: a new screen cannot fail first', async (t) => {
  const work = makeWork(t, { chain: 'assemble', targets: null });
  const passing = await passingEvidence(work);
  assert.equal(passing.job_passed, true);
  assert.equal(passing.targets_before, null);
  assert.deepEqual(work.gate.calls, []);
  writeFileSync(path.join(work.jobFolder, 'gate-results.json'), JSON.stringify({ errors: 1, namesNotReachingTier0: [] }));
  const failing = await passingEvidence(work, { designCommit: command(work.designSystem, 'git', 'rev-parse', 'HEAD') });
  assert.equal(failing.job_passed, false);
  assert.ok(failing.refusals.some((line) => /1 gate error/.test(line)), failing.refusals.join('\n'));
});

// CLS-168: a job that drafts no catalog entry is signed off state by state
// (Daniel, 2026-12-15, signoff_route_no_draft).

const fixtureWireframe = {
  container: 'sheet',
  arrangement: [{ region: 'main', needs: ['sheet', 'close-button'] }],
  needs: [
    { id: 'sheet', role: 'surface', states: [] },
    { id: 'close-button', role: 'button', states: ['hover', 'focus-visible'] },
  ],
};

function stateRecord(jobId, states = [
  ['sheet', 'default'], ['close-button', 'default'], ['close-button', 'hover'], ['close-button', 'focus-visible'],
]) {
  return {
    jobId, route: 'states', status: 'approved', signedAt: '2026-11-26T10:00:00.000Z',
    signerWords: 'each state looks right', viewer: 'https://viewer.example.invalid/#job',
    states: states.map(([need, state, approved = true]) => ({ need, state, approved })),
  };
}

// The engine's run writes the wireframe before the snapshot at finish entry.
function noDraftWork(t, record, options = {}) {
  const work = makeWork(t, { id: 'job-nodraft', ...options });
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  if (record !== undefined) writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(record, null, 2)}\n`);
  storeOutputHashes(work);
  return work;
}

test('no-draft route: finish opens both pull requests and passes a job signed off state by state', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft'));
  const interfaces = makeInterfaces(work);
  const { options, appPull } = await advanceThroughPullRequests(work, interfaces, () => work.designBase);
  interfaces.setDeploy(deployRecord(work, appPull.mergeCommit));
  assert.equal((await finishJob(options)).status, 'complete');
  const report = readJson(path.join(work.evidenceFolder, 'job-apply.json'));
  assert.equal(report.signoff_route, 'states');
  assert.deepEqual(report.draft_catalog_entries, []);
  assert.equal(report.job_passed, true);
  const signoffs = readJson(path.join(work.evidenceFolder, 'signoffs.json'));
  assert.deepEqual(signoffs.jobs, [{ job: 'job-nodraft', promote_records: 1 }]);
  assert.equal(signoffs.jobs_with_more_than_one_signoff, 0);
});

test('no-draft route: a job that drafts nothing and has no state list does not pass', async (t) => {
  const work = noDraftWork(t);
  const report = await passingEvidence(work, { designCommit: work.designBase });
  assert.equal(report.signoff_route, 'states');
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /depends on no catalog draft.*state/.test(line)), report.refusals.join('\n'));
});

test('no-draft route: a state list that misses a state or holds a rejected one fails, naming each', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft', [
    ['sheet', 'default'], ['close-button', 'default'], ['close-button', 'hover', false],
  ]));
  const report = await passingEvidence(work, { designCommit: work.designBase });
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /close-button focus-visible.*not in the sign-off/.test(line)), report.refusals.join('\n'));
  assert.ok(report.refusals.some((line) => /close-button hover.*not approved/.test(line)), report.refusals.join('\n'));
});

test('with no design-system merge there is no route to read, and the refusal names the missing merge', async (t) => {
  const work = makeWork(t);
  const report = await writeJobEvidence({
    jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot: readJson(path.join(work.jobFolder, outputHashesName)),
    state: passingState(work, null), git: makeInterfaces(work).git, gateRunner: work.gate.run, deployRecord: deployRecord(work),
  });
  assert.equal(report.signoff_route, null);
  assert.equal(report.job_passed, false);
  assert.deepEqual(report.refusals, ['the design-system pull request has no merge commit']);
});

// Before any pull request opens, finish reads the route with the evidence's own
// predicate, and refuses the record the route does not call for.

const pullRequestCalls = (interfaces) => interfaces.calls.filter(([kind]) => ['push', 'open'].includes(kind));

test('with drafts, finish refuses a state list before any pull request opens, and the evidence refuses it too', async (t) => {
  const work = makeWork(t);
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-apply'), null, 2)}\n`);
  storeOutputHashes(work);
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder }),
    /job job-apply's screen depends on drafted catalog entries at design-system head job-apply-ds \(still draft: controls\.button\), so it needs a promote record \(scripts\/promote\.mjs\), not a state-by-state sign-off/,
  );
  assert.deepEqual(pullRequestCalls(interfaces), []);
  const report = await passingEvidence(work);
  assert.equal(report.signoff_route, 'promote');
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /not a complete promote record for this job/.test(line)), report.refusals.join('\n'));
});

test('with no draft, finish refuses a promote record before any pull request opens, naming the state-by-state record', async (t) => {
  const work = noDraftWork(t);
  assert.equal(readJson(path.join(work.jobFolder, 'signoff.json')).status, 'promoted');
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder }),
    /job job-nodraft's screen depends on no catalog draft at design-system head job-apply-ds, so it needs a state-by-state sign-off \(route "states"\) listing each state Daniel approved, not a promote record/,
  );
  assert.deepEqual(pullRequestCalls(interfaces), []);
});

test('finish refuses to open a pull request when the catalog at the design-system head cannot be read', async (t) => {
  const work = makeWork(t);
  updateJob(work, { finish: { ...work.job.finish, designSystem: { ...work.job.finish.designSystem, head: 'no-such-branch' } } });
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder }),
    /finish refuses to open a pull request: the catalog at design-system head no-such-branch cannot be read from .*design-system, so the sign-off route cannot be read \(fetch a commit made on GitHub into that clone first\)/,
  );
  assert.deepEqual(pullRequestCalls(interfaces), []);
});

test('finish reads the route again at the design merge and refuses the app pull request when it changed', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft'));
  const interfaces = makeInterfaces(work);
  const options = { ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder };
  assert.equal((await finishJob(options)).status, 'waiting-design-system-merge');
  // The merge carries a draft of this job's that the reviewed head did not.
  const tierFile = path.join(work.designSystem, 'token_catalog', '02-controls.fixture.json');
  const tier = readJson(tierFile);
  tier.controls.button.$extensions['app.caelos'].draftedBy = 'job-nodraft';
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  const designPull = interfaces.pullRequests.get('fixture/design-system');
  designPull.mergeCommit = commit(work.designSystem, 'design merge drafts an entry for the job');
  designPull.mergedAt = '2026-11-26T11:00:00.000Z';
  await assert.rejects(
    finishJob(options),
    new RegExp(`job job-nodraft's screen depends on drafted catalog entries at design merge ${designPull.mergeCommit.slice(0, 7)} \\(still draft: controls\\.button\\), so it needs a promote record`),
  );
  assert.deepEqual(interfaces.calls.filter(([kind]) => ['open', 'reinstall'].includes(kind)).map(([kind, target]) => [kind, target]), [
    ['open', 'fixture/design-system'],
  ]);
});

test('no-draft route: the sign-off script validates the state list against the job wireframe', (t) => {
  const valid = noDraftWork(t, stateRecord('job-nodraft'));
  const script = path.join(repository, 'scripts', 'check-state-signoff.mjs');
  const pass = spawnSync(process.execPath, [script, '--job', valid.jobFolder], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.deepEqual(JSON.parse(pass.stdout).problems, []);
  const invalid = noDraftWork(t, stateRecord('job-nodraft', [['sheet', 'default']]));
  const fail = spawnSync(process.execPath, [script, '--job', invalid.jobFolder], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.deepEqual(JSON.parse(fail.stdout).problems, [
    'close-button default is not in the sign-off',
    'close-button hover is not in the sign-off',
    'close-button focus-visible is not in the sign-off',
  ]);
});

test('no-draft route: editing wireframe.json after the run is an engine-output edit', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft', [['sheet', 'default']]));
  // The state list shrinks to match a wireframe edited by hand after the snapshot.
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify({
    ...fixtureWireframe, needs: [fixtureWireframe.needs[0]],
  }, null, 2)}\n`);
  const report = await passingEvidence(work, { designCommit: work.designBase });
  assert.equal(report.engine_output_edited_after_run, true);
  assert.equal(report.job_passed, false);
});

test('no-draft route: a snapshot with no wireframe hash cannot carry a state sign-off', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft'));
  const snapshot = readJson(path.join(work.jobFolder, outputHashesName));
  delete snapshot.job;
  storeOutputHashes(work, snapshot);
  const report = await passingEvidence(work, { designCommit: work.designBase });
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /no wireframe\.json hash/.test(line)), report.refusals.join('\n'));
});

test('a promote record for another job does not sign this job off', async (t) => {
  const work = makeWork(t, { signoff: false });
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(promoteRecord(undefined, 'job-other'), null, 2)}\n`);
  const report = await passingEvidence(work);
  assert.equal(report.signoff_route, 'promote');
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /not a complete promote record for this job.*job-other/.test(line)), report.refusals.join('\n'));
});

// K15: every gap ends in a reference draft, the nearest entry, or a placeholder.
// A gap that ends as a deferral with no draft fails the job (S2 enforces it in
// the gap-repair run and its recount; this is the job-level half).

const canonToken = (type, value) => ({ $type: type, $value: value, $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon' } } });
const gapTiers = {
  '00-foundations.tokens.json': { base: {
    radius: { md: canonToken('dimension', { value: 12, unit: 'px' }) },
    space: { 'px-12': canonToken('dimension', { value: 12, unit: 'px' }) },
  } },
  '01-primitives.tokens.json': { primitives: { shared: {
    surface: { $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon', kind: 'surface' } } },
  } } },
};
const gapHosts = { colour: 'primitives.shared.surface', radius: 'primitives.shared.surface', shadow: 'primitives.shared.surface',
  type: null, spacing: null, motion: null, icon: 'primitives.shared.surface' };

// Each gap sits in `file`, app-relative: app/page.tsx is the fixture job's target.
function gapRecords(rows, file = 'app/page.tsx') {
  const declarations = rows.map(([property, value], n) => ({ occurrence: `css:${file}:${n}:40`, property, value, raw: `${property}: ${value}` }));
  return {
    scopes: { scopes: [{ frame: { platform: 'mobile', declarations } }] },
    predictions: [{ results: declarations.map(({ occurrence, property }, n) => ({ occurrence,
      assignment: { component: 'Sheet', target: rows[n][2], role: 'shape', property, platform: 'mobile', aliases: [] } })) }],
  };
}

async function gapRepairMerge(work, rows) {
  promoteFixture(work);
  for (const [file, value] of Object.entries(gapTiers)) {
    writeFileSync(path.join(work.designSystem, 'token_catalog', file), `${JSON.stringify(value, null, 2)}\n`);
  }
  const out = mkdtempSync(path.join(tmpdir(), 'engine-finish-gap-repair-'));
  t_after(work, () => rmSync(out, { recursive: true, force: true }));
  const run = await runGapRepair({
    checkout: work.designSystem, records: gapRecords(rows), hosts: gapHosts, guide: null, out, now: '2026-11-26T09:30:00Z',
  });
  return { run, designCommit: commit(work.designSystem, 'gap repair') };
}

function t_after(work, cleanup) {
  work.cleanups ??= [];
  work.cleanups.push(cleanup);
}

// The real promote script, run as the session runs it after Daniel's one
// sign-off: the record is the job folder's signoff.json, beside job.json.
function promoteJob(work) {
  rmSync(path.join(work.jobFolder, 'signoff.json'), { force: true });
  const result = spawnSync(process.execPath, [path.join(repository, 'scripts', 'promote.mjs'),
    '--job', work.job.id, '--record', path.join(work.jobFolder, 'signoff.json'),
    '--signer-words', 'approved', '--catalog', path.join(work.designSystem, 'token_catalog')], { encoding: 'utf8' });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  // The script stamps the wall clock; the fixture's merges are dated 2026-11-26.
  const record = { ...readJson(path.join(work.jobFolder, 'signoff.json')), signedAt: '2026-11-26T10:00:00.000Z' };
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

test('K15: a gap whose draft lands in the merge catalog leaves the job passing once promoted', async (t) => {
  const work = makeWork(t);
  t.after(() => (work.cleanups ?? []).forEach((cleanup) => cleanup()));
  const { run } = await gapRepairMerge(work, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  assert.deepEqual(run.signoff.gaps.map((gap) => gap.fill), ['reference']);
  promoteJob(work);
  const designCommit = commit(work.designSystem, 'promote the job and its gap-repair drafts');
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.gap_repair_fills_outside_k15, 0);
  assert.equal(report.gap_repair_drafts_not_in_catalog, 0);
  assert.equal(report.signoff_route, 'promote');
  assert.deepEqual(report.draft_catalog_entries, []);
  assert.equal(report.job_passed, true, report.refusals.join('\n'));
});

// Run 7's shape: gap repair is already on main (the job's design base), and
// the job's design change does not touch the gap-repair sign-off. Its screen
// still depends on the drafts gap repair filed for the gaps in its files.
async function committedGapRepair(t, rows, { file = 'app/page.tsx', id = 'job-run7' } = {}) {
  const work = makeWork(t, { id });
  t.after(() => (work.cleanups ?? []).forEach((cleanup) => cleanup()));
  for (const [name, value] of Object.entries(gapTiers)) {
    writeFileSync(path.join(work.designSystem, 'token_catalog', name), `${JSON.stringify(value, null, 2)}\n`);
  }
  const out = mkdtempSync(path.join(tmpdir(), 'engine-finish-gap-repair-'));
  t_after(work, () => rmSync(out, { recursive: true, force: true }));
  const run = await runGapRepair({
    checkout: work.designSystem, records: gapRecords(rows, file), hosts: gapHosts, guide: null, out, now: '2026-11-26T09:30:00Z',
  });
  work.job.finish.designSystem.baseCommit = commit(work.designSystem, 'gap repair lands on main');
  writeFileSync(path.join(work.jobFolder, 'job.json'), `${JSON.stringify(work.job, null, 2)}\n`);
  return { work, run, base: work.job.finish.designSystem.baseCommit };
}

const dialogDraft = { file: 'token_catalog/01-primitives.tokens.json', id: 'primitives.shared.surface.sheet.dialog-border-radius' };

test('screen drafts: a job whose only drafts come from gap repair takes the promote route and lists them', async (t) => {
  const { work, run, base } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  assert.deepEqual(run.signoff.drafts, [dialogDraft.id]);
  const report = await passingEvidence(work, { designCommit: base });
  assert.equal(report.signoff_route, 'promote');
  assert.deepEqual(report.draft_catalog_entries, [dialogDraft]);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /screen of job-run7 depends on still read draft.*dialog-border-radius/.test(line)), report.refusals.join('\n'));
});

test('screen drafts: the promote script promotes the gap-repair drafts the screen depends on, and the job passes', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  const record = promoteJob(work);
  assert.deepEqual(record.promoted.map(({ id }) => id), [dialogDraft.id]);
  const designCommit = commit(work.designSystem, 'promote the gap-repair drafts the screen depends on');
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.signoff_route, 'promote');
  assert.deepEqual(report.draft_catalog_entries, []);
  assert.equal(report.job_passed, true, report.refusals.join('\n'));
});

test('screen drafts: a job whose gap-repair drafts were promoted before its base depends on no draft', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  promoteJob(work);
  work.job.finish.designSystem.baseCommit = commit(work.designSystem, 'an earlier job promoted the drafts');
  writeFileSync(path.join(work.jobFolder, 'job.json'), `${JSON.stringify(work.job, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-run7'), null, 2)}\n`);
  storeOutputHashes(work);
  const report = await passingEvidence(work, { designCommit: work.job.finish.designSystem.baseCommit });
  assert.equal(report.signoff_route, 'states');
  assert.equal(report.job_passed, true, report.refusals.join('\n'));
});

test('screen drafts: finish refuses a state list for a job whose only drafts come from gap repair, before any pull request opens', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-run7'), null, 2)}\n`);
  storeOutputHashes(work);
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder }),
    /job job-run7's screen depends on drafted catalog entries at design-system head job-apply-ds \(still draft: primitives\.shared\.surface\.sheet\.dialog-border-radius\), so it needs a promote record/,
  );
  assert.deepEqual(pullRequestCalls(interfaces), []);
});

test('screen drafts: finish opens the design pull request once the promote script has promoted the gap-repair drafts', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  promoteJob(work);
  commit(work.designSystem, 'promote the gap-repair drafts the screen depends on');
  const interfaces = makeInterfaces(work);
  const started = await finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder });
  assert.equal(started.status, 'waiting-design-system-merge');
  assert.deepEqual(interfaces.calls.filter(([kind]) => kind === 'open'), [['open', 'fixture/design-system']]);
});

test('screen drafts: finish refuses to open a pull request when the gap-repair sign-off at the head has no gaps and drafts lists', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  writeFileSync(path.join(work.designSystem, 'token_catalog', 'gap-repair.signoff.json'), '{}\n');
  commit(work.designSystem, 'the gap-repair sign-off loses its lists');
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-run7'), null, 2)}\n`);
  storeOutputHashes(work);
  const interfaces = makeInterfaces(work);
  await assert.rejects(
    finishJob({ ...interfaces, jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder }),
    /finish refuses to open a pull request: token_catalog\/gap-repair\.signoff\.json at design-system head job-apply-ds has no gaps and drafts lists, so the sign-off route cannot be read/,
  );
  assert.deepEqual(pullRequestCalls(interfaces), []);
});

test('K15: a job that relies on the committed gap-repair sign-off is checked against its own rows', async (t) => {
  const { work, base } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  const report = await passingEvidence(work, { designCommit: base });
  assert.equal(report.gap_repair_fills_outside_k15, 0);
  assert.equal(report.gap_repair_drafts_not_in_catalog, 0);
});

test('K15: a committed gap in the screen that ends with no draft fails the job, naming the gap', async (t) => {
  const { work, run, base } = await committedGapRepair(t, [['background', 'var(--sheet-mystery)', 'dialog']]);
  assert.deepEqual(run.signoff.gaps.map((gap) => gap.fill), ['placeholder-refused']);
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-run7'), null, 2)}\n`);
  storeOutputHashes(work);
  const report = await passingEvidence(work, { designCommit: base });
  assert.equal(report.gap_repair_fills_outside_k15, 1);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /dialog background.*placeholder-refused/.test(line)), report.refusals.join('\n'));
});

test('K15: a committed draft the screen binds that is not in the merge catalog fails the job, naming it', async (t) => {
  const { work } = await committedGapRepair(t, [['border-radius', 'var(--base-radius-md)', 'dialog']]);
  writeFileSync(path.join(work.designSystem, 'token_catalog', '01-primitives.tokens.json'),
    `${JSON.stringify(gapTiers['01-primitives.tokens.json'], null, 2)}\n`);
  const designCommit = commit(work.designSystem, 'the job loses the gap-repair draft');
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.gap_repair_drafts_not_in_catalog, 1);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /draft primitives\.shared\.surface\.sheet\.dialog-border-radius is not in the catalog/.test(line)), report.refusals.join('\n'));
});

test('K15: a committed gap-repair sign-off with no gaps and drafts lists refuses a job that did not write it', async (t) => {
  const work = noDraftWork(t, stateRecord('job-nodraft'));
  writeFileSync(path.join(work.designSystem, 'token_catalog', 'gap-repair.signoff.json'), '{"gaps": "unreadable"}\n');
  work.job.finish.designSystem.baseCommit = commit(work.designSystem, 'a broken gap-repair sign-off lands on main');
  writeFileSync(path.join(work.jobFolder, 'job.json'), `${JSON.stringify(work.job, null, 2)}\n`);
  const report = await passingEvidence(work, { designCommit: work.job.finish.designSystem.baseCommit });
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /gap-repair\.signoff\.json at design merge .* has no gaps and drafts lists/.test(line)), report.refusals.join('\n'));
});

test('screen drafts: the job that writes the sign-off is checked on every row, but depends only on its screen\'s rows', async (t) => {
  const work = makeWork(t);
  t.after(() => (work.cleanups ?? []).forEach((cleanup) => cleanup()));
  promoteFixture(work);
  for (const [file, value] of Object.entries(gapTiers)) {
    writeFileSync(path.join(work.designSystem, 'token_catalog', file), `${JSON.stringify(value, null, 2)}\n`);
  }
  const out = mkdtempSync(path.join(tmpdir(), 'engine-finish-gap-repair-'));
  t_after(work, () => rmSync(out, { recursive: true, force: true }));
  await runGapRepair({
    checkout: work.designSystem,
    records: gapRecords([['border-radius', 'var(--base-radius-md)', 'dialog'], ['background', 'var(--sheet-mystery)', 'dialog']],
      'components/other/sheet.module.css'),
    hosts: gapHosts, guide: null, out, now: '2026-11-26T09:30:00Z',
  });
  const designCommit = commit(work.designSystem, 'the job writes a sign-off with rows outside its screen');
  const report = await passingEvidence(work, { designCommit });
  // K15 reads every row the job wrote; the draft is not the screen's, so the
  // evidence does not list it and the promote script would not promote it.
  assert.equal(report.gap_repair_fills_outside_k15, 1);
  assert.equal(report.gap_repair_drafts_not_in_catalog, 0);
  assert.deepEqual(report.draft_catalog_entries, []);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /dialog background.*placeholder-refused/.test(line)), report.refusals.join('\n'));
});

test('K15: a job with no gap rows in its screen is not tied to the committed sign-off', async (t) => {
  const { work, base } = await committedGapRepair(t, [['background', 'var(--sheet-mystery)', 'dialog']], { file: 'components/other/sheet.module.css' });
  writeFileSync(path.join(work.jobFolder, 'wireframe.json'), `${JSON.stringify(fixtureWireframe, null, 2)}\n`);
  writeFileSync(path.join(work.jobFolder, 'signoff.json'), `${JSON.stringify(stateRecord('job-run7'), null, 2)}\n`);
  storeOutputHashes(work);
  const report = await passingEvidence(work, { designCommit: base });
  assert.equal(report.gap_repair_fills_outside_k15, null);
  assert.equal(report.gap_repair_drafts_not_in_catalog, null);
  assert.equal(report.signoff_route, 'states');
  assert.equal(report.job_passed, true, report.refusals.join('\n'));
});

test('K15: a gap whose listed draft never reached the catalog fails the job, naming the draft', async (t) => {
  const work = makeWork(t);
  t.after(() => (work.cleanups ?? []).forEach((cleanup) => cleanup()));
  promoteFixture(work);
  for (const [file, value] of Object.entries(gapTiers)) {
    writeFileSync(path.join(work.designSystem, 'token_catalog', file), `${JSON.stringify(value, null, 2)}\n`);
  }
  const out = mkdtempSync(path.join(tmpdir(), 'engine-finish-gap-repair-'));
  t_after(work, () => rmSync(out, { recursive: true, force: true }));
  const run = await runGapRepair({
    checkout: work.designSystem, records: gapRecords([['border-radius', 'var(--base-radius-md)', 'dialog']]),
    hosts: gapHosts, guide: null, out, now: '2026-11-26T09:30:00Z',
  });
  assert.deepEqual(run.signoff.drafts, ['primitives.shared.surface.sheet.dialog-border-radius']);
  // The draft write is lost: the catalog goes back to its state before gap repair.
  writeFileSync(path.join(work.designSystem, 'token_catalog', '01-primitives.tokens.json'),
    `${JSON.stringify(gapTiers['01-primitives.tokens.json'], null, 2)}\n`);
  const designCommit = commit(work.designSystem, 'gap repair without its draft');
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.gap_repair_fills_outside_k15, 0);
  assert.equal(report.gap_repair_drafts_not_in_catalog, 1);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /draft primitives\.shared\.surface\.sheet\.dialog-border-radius is not in the catalog/.test(line)), report.refusals.join('\n'));
});

test('K15: a gap that ends as a deferral with no draft fails the job, naming the gap', async (t) => {
  const work = makeWork(t);
  t.after(() => (work.cleanups ?? []).forEach((cleanup) => cleanup()));
  const { run, designCommit } = await gapRepairMerge(work, [['background', 'var(--sheet-mystery)', 'dialog']]);
  assert.deepEqual(run.signoff.gaps.map((gap) => gap.fill), ['placeholder-refused']);
  assert.deepEqual(run.signoff.drafts, []);
  const report = await passingEvidence(work, { designCommit });
  assert.equal(report.gap_repair_fills_outside_k15, 1);
  assert.equal(report.job_passed, false);
  assert.ok(report.refusals.some((line) => /dialog background.*placeholder-refused/.test(line)), report.refusals.join('\n'));
});

test('fail-then-pass: the default runner runs the real enforcer gate on each commit with the base commit gate config', async (t) => {
  const { runGateAtCommit } = await import('../atelier-engine/lib/gate-at-commit.mjs');
  const app = mkdtempSync(path.join(tmpdir(), 'engine-finish-gate-'));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  command(app, 'git', 'init', '-q');
  mkdirSync(path.join(app, 'app'));
  const config = { name: 'fixture-app', scan: { include: ['app/**'], types: ['css'] }, tokens: { css: ['tokens.css'] } };
  writeFileSync(path.join(app, 'design-system-enforcer-gate.config.json'), `${JSON.stringify(config)}\n`);
  writeFileSync(path.join(app, 'tokens.css'), ':root {\n  --base-radius-md: 12px;\n  --base-space-px-4: 4px;\n}\n');
  writeFileSync(path.join(app, 'app/card.css'), '.card {\n  border-radius: 7px;\n  padding: 5px;\n}\n');
  const base = commit(app, 'base fails the gate');
  writeFileSync(path.join(app, 'app/card.css'), '.card {\n  border-radius: var(--base-radius-md);\n  padding: var(--base-space-px-4);\n}\n');
  const fixed = commit(app, 'fix');
  writeFileSync(path.join(app, 'app/card.css'), '.card {\n  border-radius: 7px;\n}\n');
  writeFileSync(path.join(app, 'design-system-enforcer-gate.config.json'), `${JSON.stringify({ ...config, scan: { ...config.scan, include: ['none/**'] } })}\n`);
  const loosened = commit(app, 'regress and loosen the gate config');

  const before = await runGateAtCommit({ folder: app, commit: base, configCommit: base });
  assert.deepEqual([before.files, before.errors, before.findings.map(({ file, rule }) => `${file} ${rule}`)],
    [1, 2, ['app/card.css radius', 'app/card.css spacing']]);
  const after = await runGateAtCommit({ folder: app, commit: fixed, configCommit: base });
  assert.equal(after.errors, 0);
  const pinned = await runGateAtCommit({ folder: app, commit: loosened, configCommit: base });
  assert.equal(pinned.errors, 1, 'the base commit config is used, so loosening the config does not hide the finding');
  assert.equal(command(app, 'git', 'worktree', 'list').split('\n').length, 1, 'the temporary worktree is removed');
  assert.equal(command(app, 'git', 'status', '--porcelain'), '');
  await assert.rejects(runGateAtCommit({ folder: app, commit: 'f'.repeat(40), configCommit: base }), /fatal|invalid reference|not a valid/);
});

// A gate report the proof cannot read stops the proof with an error; it never
// reads as 0. Each stub gate prints one defect on an otherwise valid report and
// exits 0, so the report itself is the only thing wrong.

const noCountGateReport = { files: 3, tokens: 12, findings: [], namesNotReachingTier0: [] };
const cleanGateReport = { ...noCountGateReport, errors: 0 };

function stubGateRunner(work, output, exitCode = 0) {
  const script = path.join(work.root, 'stub-enforcer-gate.mjs');
  writeFileSync(script, `process.stdout.write(${JSON.stringify(output)});\nprocess.exitCode = ${exitCode};\n`);
  return async (options) => {
    const { runGateAtCommit } = await import('../atelier-engine/lib/gate-at-commit.mjs');
    return runGateAtCommit({ ...options, script });
  };
}

test('gate report guard: the stub gate seam returns a readable report unchanged', async (t) => {
  const work = makeWork(t);
  const report = withFindings(cleanGateReport, [gateFinding('app/page.tsx')]);
  const read = await stubGateRunner(work, JSON.stringify(report), 1)({ folder: work.app, commit: work.appBase, configCommit: work.appBase });
  assert.deepEqual(read, report);
});

for (const [defect, output, message] of [
  ['empty output', '', /enforcer gate on app commit \w{7} printed no JSON report/],
  ['output that is not JSON', 'TypeError: cannot read the gate config\n', /enforcer gate on app commit \w{7} printed no JSON report/],
  ['JSON with no error count', JSON.stringify(noCountGateReport), /the gate report has no error count; the Apply proof cannot read it/],
  ['a negative error count', JSON.stringify({ ...cleanGateReport, errors: -1 }), /the gate report has no error count; the Apply proof cannot read it/],
]) {
  test(`gate report guard: ${defect} stops the proof with an error and never reads as 0`, async (t) => {
    const work = makeWork(t);
    const gateRunner = stubGateRunner(work, output);
    await assert.rejects(gateRunner({ folder: work.app, commit: work.appBase, configCommit: work.appBase }), message);
    await assert.rejects(writeJobEvidence({
      jobFolder: work.jobFolder, evidenceFolder: work.evidenceFolder, snapshot: readJson(path.join(work.jobFolder, outputHashesName)),
      state: passingState(work, promoteFixture(work)), git: makeInterfaces(work).git, gateRunner, deployRecord: deployRecord(work),
    }), message);
    assert.equal(existsSync(path.join(work.evidenceFolder, work.job.finish.evidenceFile)), false, 'no job report is written');
    assert.equal(command(work.app, 'git', 'worktree', 'list').split('\n').length, 1, 'the temporary worktree is removed');
  });
}

// Run 7's gate: identification (semantic-ownership score) and catalog-owned
// (live recount), printed together; either half failing fails the script.

function ownershipFixture(t, score) {
  const root = mkdtempSync(path.join(tmpdir(), 'engine-finish-ownership-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = path.join(root, 'checkout');
  mkdirSync(path.join(checkout, 'token_catalog'), { recursive: true });
  for (const [file, value] of Object.entries(gapTiers)) {
    writeFileSync(path.join(checkout, 'token_catalog', file), `${JSON.stringify(value, null, 2)}\n`);
  }
  const records = path.join(root, 'records');
  mkdirSync(records);
  const { scopes, predictions } = gapRecords([['border-radius', 'var(--base-radius-md)', 'dialog']]);
  writeFileSync(path.join(records, 'semantic-scopes.json'), JSON.stringify(scopes));
  writeFileSync(path.join(records, 'semantic-predictions.json'), JSON.stringify(predictions));
  const ownership = path.join(root, 'semantic-ownership.json');
  writeFileSync(ownership, JSON.stringify({ score }));
  return { root, checkout, records, ownership };
}

function ownershipGateRun({ checkout, records, ownership }) {
  const run = spawnSync(process.execPath, [path.join(repository, 'scripts', 'ownership-gate.mjs'),
    '--ownership', ownership, '--checkout', checkout, '--records', records], { encoding: 'utf8' });
  return { status: run.status, verdict: run.stdout ? JSON.parse(run.stdout) : null, stderr: run.stderr };
}

test('ownership gate: prints both halves and fails when the catalog-owned half is below its bar', async (t) => {
  const fixture = ownershipFixture(t, { denominator: 91, required: 64, correct: 90 });
  await runGapRepair({
    checkout: fixture.checkout, records: gapRecords([['border-radius', 'var(--base-radius-md)', 'dialog']]),
    hosts: gapHosts, guide: null, out: path.join(fixture.root, 'out'), now: '2026-11-26T09:30:00Z',
  });
  const { status, verdict } = ownershipGateRun(fixture);
  assert.equal(status, 1);
  assert.deepEqual(verdict.identification, { correct: 90, required: 64, denominator: 91, passed: true, source: fixture.ownership });
  assert.deepEqual(verdict.catalog_owned, { owned: 1, owned_required: 41, denominator: 1, passed: false, checkout: fixture.checkout });
  assert.equal(verdict.passed, false);
});

test('ownership gate: an identification score below its bar fails, and both halves passing passes', async () => {
  const { identificationHalf, catalogOwnedHalf } = await import('../scripts/ownership-gate.mjs');
  assert.equal(identificationHalf({ score: { correct: 63, required: 64, denominator: 91 } }, 'fixture').passed, false);
  assert.equal(identificationHalf({ score: { correct: 64, required: 64, denominator: 91 } }, 'fixture').passed, true);
  assert.equal(catalogOwnedHalf({ owned: 49, owned_required: 41, denominator: 58 }, 'fixture').passed, true);
  assert.equal(catalogOwnedHalf({ owned: 40, owned_required: 41, denominator: 58 }, 'fixture').passed, false);
  assert.throws(() => catalogOwnedHalf({ owned: 41.5, owned_required: 41, denominator: 58 }, 'fixture'), /owned is missing or not a whole number/);
});

test('ownership gate: a missing or non-integer identification score exits 2', (t) => {
  for (const score of [{ required: 64, denominator: 91 }, { correct: '90', required: 64, denominator: 91 }]) {
    const { status, verdict, stderr } = ownershipGateRun(ownershipFixture(t, score));
    assert.equal(status, 2);
    assert.equal(verdict, null);
    assert.match(stderr, /score\.correct is missing or not a whole number/);
  }
});
