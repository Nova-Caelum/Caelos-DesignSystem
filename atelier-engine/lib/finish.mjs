import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  jobFoldersUnder, readEngineOutputHashes, signoffRouteAt, writeCompleteEvidenceSet,
} from './evidence.mjs';
import { requireFaithfulCopy } from '../steps/faithful-copy.mjs';
import { writeCardsReport } from './cards-report.mjs';
import { pinApp } from '../steps/pin-app.mjs';
import { runGateAtCommit } from './gate-at-commit.mjs';
import { isStateRecord, jobStateSignoffProblems } from './state-signoff.mjs';

const stateName = 'finish-state.json';

function json(file, label = file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} cannot be read as JSON: ${error.message}`);
  }
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function commandJson(command, args, cwd) {
  return JSON.parse(execFileSync(command, args, { cwd, encoding: 'utf8' }));
}

const defaultGithub = {
  async openPullRequest({ repository, base, head, title }) {
    const url = execFileSync('gh', [
      'pr', 'create', '--repo', repository, '--base', base, '--head', head,
      '--title', title, '--body', 'Opened by the Caelos engine finish step.',
    ], { encoding: 'utf8' }).trim();
    const number = Number(url.split('/').at(-1));
    if (!Number.isInteger(number)) throw new Error(`GitHub did not return a pull request number: ${url}`);
    return { number };
  },
  async getPullRequest({ repository, number }) {
    const value = commandJson('gh', ['pr', 'view', String(number), '--repo', repository, '--json', 'number,mergeCommit,mergedAt']);
    return { number: value.number, mergeCommit: value.mergeCommit?.oid || null, mergedAt: value.mergedAt || null };
  },
  async getCheckRuns({ repository, commit }) {
    return commandJson('gh', ['api', `repos/${repository}/commits/${commit}/check-runs`]).check_runs
      .map(({ id, conclusion }) => ({ id, conclusion }));
  },
};

const defaultGit = {
  async push({ folder, head }) {
    execFileSync('git', ['push', '-u', 'origin', head], { cwd: folder, stdio: 'inherit' });
  },
  async changedFiles({ folder, baseCommit, commit }) {
    const text = execFileSync('git', ['diff', '--name-only', baseCommit, commit], { cwd: folder, encoding: 'utf8' }).trim();
    return text ? text.split('\n') : [];
  },
  async readFileAt({ folder, commit, file }) {
    return execFileSync('git', ['show', `${commit}:${file}`], { cwd: folder });
  },
  async listFilesAt({ folder, commit, directory }) {
    const text = execFileSync('git', ['ls-tree', '-r', '--name-only', commit, '--', directory], {
      cwd: folder, encoding: 'utf8',
    }).trim();
    return text ? text.split('\n') : [];
  },
  async isAncestor({ folder, ancestor, commit }) {
    try {
      const resolved = execFileSync('git', ['rev-parse', '--verify', `${commit}^{commit}`], {
        cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      execFileSync('git', ['merge-base', '--is-ancestor', ancestor, resolved], {
        cwd: folder, stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  },
};
const defaultGitReads = Object.fromEntries(Object.entries(defaultGit).filter(([name]) => name !== 'push'));

export const defaultDeployReader = {
  async read() {
    let argv;
    try {
      argv = JSON.parse(process.env.CAELOS_DEPLOY_ID_COMMAND || 'null');
    } catch {
      throw new Error('CAELOS_DEPLOY_ID_COMMAND must be a JSON array containing a command and its arguments');
    }
    if (!Array.isArray(argv) || !argv.length || !argv.every((part) => typeof part === 'string')) {
      throw new Error('set CAELOS_DEPLOY_ID_COMMAND to a JSON command array before reading the deploy record');
    }
    const id = execFileSync(argv[0], argv.slice(1), { encoding: 'utf8' }).trim();
    if (!/^[0-9a-f]{7,}$/i.test(id)) throw new Error('the configured deploy reader did not return a short hexadecimal commit id');
    return { id };
  },
};

function successful(checks) {
  return checks.length > 0 && checks.every(({ conclusion }) => conclusion === 'success');
}

function result(jobFolder, state, status) {
  const value = { ...state, status };
  writeJson(path.join(jobFolder, 'finish.json'), value);
  return value;
}

// A job is signed off by its promote record, or, when its screen depends on no
// catalog draft, by Daniel's state-by-state approval (atelier-engine/lib/state-signoff.mjs).
// requireRoute checks which of the two the job's route calls for.
function requireSignoff(jobFolder, job) {
  const file = path.join(jobFolder, 'signoff.json');
  if (!existsSync(file)) throw new Error('finish refuses to open a pull request until the job folder holds a promote record or a state-by-state sign-off');
  const record = json(file, 'signoff.json');
  if (isStateRecord(record)) {
    const problems = jobStateSignoffProblems(jobFolder, record, job.id);
    if (problems.length) throw new Error(`finish refuses to open a pull request until the state-by-state sign-off is complete: ${problems.join('; ')}`);
    return record;
  }
  if (record.status !== 'promoted') throw new Error('finish refuses to open a pull request until the promote record is complete');
  return record;
}

// CLS-168. Before each pull request opens, the route is read with the evidence's
// own predicate (signoffRouteAt) at the commit that pull request puts up for
// review: the design-system head for the first, the design merge for the app's.
// A record of the other route is refused, naming the record the job needs.
async function requireRoute({
  job, record, commit, label, git,
}) {
  const refuse = (reason) => new Error(`finish refuses to open a pull request: ${reason}`);
  let routing;
  try {
    routing = await signoffRouteAt({
      job, commit, label, git,
    });
  } catch (error) {
    throw refuse(`the catalog at ${label} cannot be read from ${job.finish.designSystem.folder}, so the sign-off route cannot be read (fetch a commit made on GitHub into that clone first): ${error.message.split('\n')[0]}`);
  }
  const { route, screen, gapRepair } = routing;
  if (gapRepair.refusal) throw refuse(`${gapRepair.refusal}, so the sign-off route cannot be read`);
  if (route === 'promote' && isStateRecord(record)) {
    const drafts = screen.drafts.length ? ` (still draft: ${screen.drafts.map(({ id }) => id).join(', ')})` : '';
    throw refuse(`job ${job.id}'s screen depends on drafted catalog entries at ${label}${drafts}, so it needs a promote record (scripts/promote.mjs), not a state-by-state sign-off`);
  }
  if (route === 'states' && !isStateRecord(record)) {
    throw refuse(`job ${job.id}'s screen depends on no catalog draft at ${label}, so it needs a state-by-state sign-off (route "states") listing each state Daniel approved, not a promote record`);
  }
}

export async function finishJob({
  jobFolder, evidenceFolder, github = defaultGithub, git: injectedGit = defaultGit,
  deployReader = defaultDeployReader, pin = pinApp, gateRunner = runGateAtCommit,
}) {
  // A caller injects the git operations it replaces; the reads it leaves out use
  // the real clones. push is never filled in for an injected git.
  const git = { ...defaultGitReads, ...injectedGit };
  const job = json(path.join(jobFolder, 'job.json'), 'job.json');
  if (!job.finish || !job.finish.designSystem) throw new Error('job.json must contain finish.designSystem configuration');
  const record = requireSignoff(jobFolder, job);
  try {
    requireFaithfulCopy(jobFolder);
  } catch (error) {
    throw new Error(`finish refused: ${error.message}`);
  }
  writeCardsReport(jobFolder);
  if (job.finish.blockers?.length) throw new Error(`finish refused: ${job.finish.blockers.join('; ')}`);
  const evidence = evidenceFolder || job.finish.evidenceFolder;
  if (!evidence) throw new Error('finish requires an evidence folder argument or job.finish.evidenceFolder');
  const outputHashes = readEngineOutputHashes(jobFolder);
  const jobFolders = jobFoldersUnder(path.dirname(path.resolve(jobFolder)));
  const stateFile = path.join(jobFolder, stateName);
  const state = existsSync(stateFile) ? json(stateFile, stateName) : {};
  const save = () => writeJson(stateFile, state);
  const design = job.finish.designSystem;

  if (!state.designSystemPullRequest) {
    await requireRoute({
      job, record, commit: design.head, label: `design-system head ${design.head}`, git,
    });
    await git.push({ folder: design.folder, head: design.head });
    const opened = await github.openPullRequest({
      repository: design.repository, base: design.base, head: design.head,
      title: `${job.id}: design-system outputs`,
    });
    state.designSystemPullRequest = opened.number;
    save();
    return result(jobFolder, state, 'waiting-design-system-merge');
  }

  const designPull = await github.getPullRequest({
    repository: design.repository, number: state.designSystemPullRequest,
  });
  if (!designPull.mergeCommit) return result(jobFolder, state, 'waiting-design-system-merge');
  state.designSystemMergeCommit = designPull.mergeCommit;
  const designChecks = await github.getCheckRuns({ repository: design.repository, commit: designPull.mergeCommit });
  if (!successful(designChecks)) return result(jobFolder, state, 'waiting-design-system-checks');
  state.designSystemCheckRunIds = designChecks;
  save();

  async function recordOutcome(deployRecord) {
    state.report = await writeCompleteEvidenceSet({
      jobFolders, jobFolder, evidenceFolder: evidence, snapshot: outputHashes, state, git, deployRecord, gateRunner,
    });
    save();
    return result(jobFolder, state, state.report.job_passed === true ? 'complete' : 'failed');
  }

  if (!job.finish.app) return recordOutcome(null);

  const app = job.finish.app;
  if (!state.appPullRequest) {
    await requireRoute({
      job, record, commit: state.designSystemMergeCommit,
      label: `design merge ${String(state.designSystemMergeCommit).slice(0, 7)}`, git,
    });
  }
  if (!state.pinCommit) {
    const pinned = await pin({
      appFolder: app.folder, designSystemCommit: state.designSystemMergeCommit,
      dependency: app.dependency,
    });
    if (!pinned?.commit) throw new Error('pin deployment step did not return an app commit; the app pull request is refused');
    state.pinCommit = pinned.commit;
    save();
  }
  if (!state.appPullRequest) {
    await git.push({ folder: app.folder, head: app.head });
    const opened = await github.openPullRequest({
      repository: app.repository, base: app.base, head: app.head,
      title: `${job.id}: app integration`,
    });
    state.appPullRequest = opened.number;
    save();
    return result(jobFolder, state, 'waiting-app-merge');
  }

  const appPull = await github.getPullRequest({ repository: app.repository, number: state.appPullRequest });
  if (!appPull.mergeCommit) return result(jobFolder, state, 'waiting-app-merge');
  state.appMergeCommit = appPull.mergeCommit;
  state.appMergedAt = appPull.mergedAt;
  const appChecks = await github.getCheckRuns({ repository: app.repository, commit: appPull.mergeCommit });
  if (!successful(appChecks)) return result(jobFolder, state, 'waiting-app-checks');
  state.appCheckRunIds = appChecks;
  const deployRecord = await deployReader.read({ appMergeCommit: state.appMergeCommit });
  const deployMatchesAppMerge = Boolean(deployRecord?.id) && await git.isAncestor({
    folder: app.folder, ancestor: state.appMergeCommit, commit: deployRecord.id,
  });
  if (!deployMatchesAppMerge) {
    save();
    return result(jobFolder, state, 'waiting-deploy');
  }
  state.deployRecord = deployRecord;
  return recordOutcome(deployRecord);
}

async function main() {
  const jobIndex = process.argv.indexOf('--job');
  const evidenceIndex = process.argv.indexOf('--evidence');
  const jobFolder = jobIndex >= 0 ? process.argv[jobIndex + 1] : null;
  const evidenceFolder = evidenceIndex >= 0 ? process.argv[evidenceIndex + 1] : undefined;
  if (!jobFolder) throw new Error('usage: finish <name> --job <folder> [--evidence <folder>]');
  const value = await finishJob({ jobFolder, evidenceFolder });
  if (value.status === 'failed') throw new Error('finish evidence failed. Review the report in finish.json before retrying.');
  if (value.status !== 'complete') process.exitCode = 75;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
