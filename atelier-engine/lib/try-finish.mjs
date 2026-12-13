import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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
    integrateResults: 'integrate.json',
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
  const report = JSON.parse(gate.stdout);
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
      'scripts/behaviour-check/run-behaviours.mjs', '--app', rebuiltUrl,
      '--behaviours', input, '--out', results, '--unsteady', path.join(jobFolder, 'unsteady-lines.json'),
    ], [0, 1]);
    if (check.status !== 0) {
      problems.push(check.stderr.trim() || 'Behaviour check failed');
    }
  }
  const behaviour = read(results);
  if (behaviour.summary?.failed !== 0 || !(behaviour.summary?.total > 0)) problems.push('Behaviour evidence is missing or failed');
  if (gate.status !== 0 || report.errors !== 0 || !report.files || !report.tokens
    || !Array.isArray(report.namesNotReachingTier0) || report.namesNotReachingTier0.length)
    problems.push('App gate failed or Tier 0 evidence is incomplete');
  if (!finish.app.repository || !finish.designSystem.repository) problems.push('GitHub origins are required for finish');
  finish.blockers = problems;
  storeEngineOutputHashes(jobFolder, finish);
  writeFileSync(path.join(jobFolder, 'run-summary.md'), [
    `# Apply run ${job.id}`, '', '**Daniel reviewed:** no', '',
    `- Design system base ${finish.designSystem.baseCommit}`,
    `- App base ${finish.app.baseCommit}`,
    `- Behaviour failures ${behaviour.summary?.failed ?? 'unverified'}`,
    `- App gate errors ${report.errors}`,
    `- Names without Tier 0 ${report.namesNotReachingTier0?.length ?? 'unverified'}`,
    ...problems.map(problem => `- Blocked. ${problem}`),
    '', 'Promotion and reviewed integration are separate.', '',
  ].join('\n'));
  write(jobFile, { ...job, finish });
  return { blockers: problems };
}
