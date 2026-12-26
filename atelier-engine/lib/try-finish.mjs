import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cardsReport } from './cards-report.mjs';
import { storeEngineOutputHashes } from './evidence.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

function run(cwd, command, args, statuses = [0]) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (!statuses.includes(result.status)) {
    throw new Error(result.error?.message || result.stderr.trim() || `${command} exited ${result.status}`);
  }
  return result;
}

function repositoryConfig(folder, head, baseCommit) {
  // Accept only credential-free GitHub identifiers. A local scratch job can run without a remote.
  const origin = run(folder, 'git', ['config', '--get', 'remote.origin.url',
    '^(https://github[.]com/|git@github[.]com:|ssh://git@github[.]com/)[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'], [0, 1]);
  const repository = origin.stdout.trim().split(/github\.com[/:]/u)[1]?.replace(/\.git$/u, '') ?? null;
  const ref = run(folder, 'git', ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], [0, 1]);
  const base = ref.stdout.trim().replace(/^origin\//u, '') || 'main';
  const files = run(folder, 'git', ['diff', '--name-only', '-z', '--diff-filter=ACMRT', baseCommit, '--']);
  const outputs = files.stdout.split('\0').filter(Boolean).map(file => ({ path: file }));
  return { folder, repository, base, head, baseCommit, outputs };
}

// Land enforces the whole-app contract and baseline. Finish also needs zero errors
// on the actual outputs and a complete Tier 0 trace for the eventual merge.
export function scopeGateReport(report, outputs, exitCode) {
  const changed = new Set(outputs.map(output => output.path));
  const inScope = ({ file }) => file === '(project)' || changed.has(file);
  const valid = row => typeof row?.file === 'string' && row.file.length > 0;
  if (!(report.files > 0 && report.tokens > 0)
    || !Array.isArray(report.findings) || !report.findings.every(valid)
    || !Array.isArray(report.namesNotReachingTier0) || !report.namesNotReachingTier0.every(valid)
    || report.findings.filter(row => row.severity === 'error').length !== report.errors
    || exitCode !== (report.errors ? 1 : 0)) {
    throw new Error('Incomplete app gate or Tier 0 evidence. See gate-full.json');
  }
  const findings = report.findings.filter(inScope);
  return {
    scope: 'changed files and project-wide rules',
    fullReport: 'gate-full.json', fullErrors: report.errors, files: report.files, tokens: report.tokens,
    errors: findings.filter(row => row.severity === 'error').length, findings,
    // Evidence checks this list against the actual merged diff, including any additional files.
    namesNotReachingTier0: report.namesNotReachingTier0,
    changedTierZeroFailures: report.namesNotReachingTier0.filter(inScope).length,
  };
}

export function prepareFinishInputs(jobFolder, worktrees) {
  const jobFile = path.join(jobFolder, 'job.json');
  const job = read(jobFile);
  write(jobFile, { ...job, finish: { ...job.finish, blockers: ['Checks incomplete'] } });
  const { designSystem, app } = worktrees;
  const head = `run/${job.id}`;
  const manifest = read(path.join(app, 'package.json'));
  const dependency = ['caelos-design-system-catalog', '@caelos/design-system'].find(name =>
    ['dependencies', 'devDependencies', 'optionalDependencies'].some(group => manifest[group]?.[name]));
  const finish = {
    evidenceFile: `job-${job.id}.json`,
    evidenceFolder: path.join(path.dirname(jobFolder), 'evidence'),
    behaviourResults: 'behaviour-results.json',
    gateResults: 'gate-results.json',
    designSystem: repositoryConfig(designSystem, head, job.tryBase.designSystem),
    app: { ...repositoryConfig(app, head, job.tryBase.app), dependency },
  };
  mkdirSync(finish.evidenceFolder, { recursive: true });
  const config = read(path.join(app, 'design-system-enforcer-gate.config.json'));
  config.tierZero ??= { css: [path.join(designSystem, 'generated', 'tokens.css')] };
  const gateConfig = path.join(jobFolder, 'gate-config.json');
  write(gateConfig, config);
  const gate = run(designSystem, process.execPath, [
    'scripts/design-system-enforcer-gate/design-system-enforcer-gate.mjs', '--json', '--config', gateConfig, app,
  ], [0, 1]);
  const raw = JSON.parse(gate.stdout);
  write(path.join(jobFolder, 'gate-full.json'), raw);
  const report = scopeGateReport(raw, finish.app.outputs, gate.status);
  const contract = run(designSystem, process.execPath, [
    'scripts/check-app.mjs', '--check-contract', '--baseline', 'gate-baseline.json',
    '--base', finish.app.baseCommit, app,
  ], [0, 1]);
  report.contract = { base: finish.app.baseCommit, exitCode: contract.status, summary: contract.stdout.trim() };
  write(path.join(jobFolder, finish.gateResults), report);

  const { rebuiltUrl } = read(path.join(jobFolder, 'observe.json'));
  const results = path.join(jobFolder, finish.behaviourResults);
  write(results, { status: 'unverified', summary: { failed: null } });
  const problems = [];
  if (!dependency) problems.push('App catalog dependency is missing');
  if (!job.behaviourVerified) {
    problems.push('No behaviour list supplied');
  } else {
    // Run only this job’s list, anchored to the same pinned source checked at preflight.
    const input = path.join(jobFolder, 'finish-input');
    mkdirSync(input, { recursive: true });
    const list = read(path.join(jobFolder, 'behaviours.json'));
    copyFileSync(path.join(jobFolder, 'source-screen'), path.join(input, 'source-screen.tsx'));
    write(path.join(input, 'behaviours.json'), { ...list, screen: './source-screen.tsx' });
    const check = run(designSystem, process.execPath, [
      'scripts/behaviour-check/run-behaviours.mjs', '--app', new URL(rebuiltUrl).origin,
      '--behaviours', input, '--out', results, '--unsteady', path.join(jobFolder, 'unsteady-lines.json'),
    ], [0, 1]);
    if (check.status !== 0) {
      problems.push(check.stderr.trim() || 'Behaviour check failed');
    }
  }
  const behaviour = read(results);
  if (behaviour.summary?.failed !== 0 || !(behaviour.summary?.total > 0)) problems.push('Behaviour evidence is missing or failed');
  if (contract.status !== 0) problems.push('App contract or baseline check failed');
  if (report.errors || report.changedTierZeroFailures) problems.push('App gate or Tier 0 failed on changed files');
  if (!finish.app.repository || !finish.designSystem.repository) problems.push('GitHub origins are required for finish');
  finish.blockers = problems;
  storeEngineOutputHashes(jobFolder, finish);
  writeFileSync(path.join(jobFolder, 'run-summary.md'), [
    `# Apply run ${job.id}`, '', '**Daniel reviewed:** no', '',
    `- Design system base ${finish.designSystem.baseCommit}`,
    `- App base ${finish.app.baseCommit}`,
    `- Behaviour failures ${behaviour.summary?.failed ?? 'unverified'}`,
    `- App contract and baseline exit code ${contract.status}`,
    `- Changed files and project rules, ${report.errors} errors, ${report.changedTierZeroFailures} names without Tier 0`,
    `- Full app (gate-full.json), ${report.fullErrors} errors, ${report.namesNotReachingTier0.length} names without Tier 0`,
    ...problems.map(problem => `- Blocked. ${problem}`),
    '', 'Promotion and reviewed integration are separate.', '', ...cardsReport(jobFolder), '',
  ].join('\n'));
  write(jobFile, { ...job, finish });
  return { blockers: problems };
}
