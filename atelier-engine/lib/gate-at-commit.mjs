// Run the enforcer gate on one app commit, as the Apply proof needs it: the
// engine reads each target's findings on the app base commit (before the run)
// and on the app merge commit (after it). It never reads gate-baseline.json or
// the executor's numbers for this.
//
// The commit is checked out to a temporary worktree outside the app folder, and
// the gate runs there with the gate config committed at `configCommit` (the app
// base commit), so both halves of the proof use one checker and one config: a
// job cannot pass by loosening the gate config.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG_FILE = 'design-system-enforcer-gate.config.json';

function gateScript() {
  return fileURLToPath(new URL('../../scripts/design-system-enforcer-gate/design-system-enforcer-gate.mjs', import.meta.url));
}

function fileAt(folder, commit, file) {
  const shown = spawnSync('git', ['show', `${commit}:${file}`], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] });
  return shown.status === 0 ? shown.stdout : null;
}

const short = (commit) => String(commit).slice(0, 7);

// Fail closed: a report the proof cannot trust is an error, never a zero.
export function validateGateReport(report, label) {
  const problem = (text) => new Error(`${label}: ${text}; the Apply proof cannot read it`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw problem('the gate report is not a JSON object');
  if (!Number.isSafeInteger(report.files) || report.files <= 0) throw problem('the gate scanned no files');
  if (!Number.isSafeInteger(report.tokens) || report.tokens <= 0) throw problem('the gate loaded no tokens');
  if (!Number.isSafeInteger(report.errors) || report.errors < 0) throw problem('the gate report has no error count');
  if (!Array.isArray(report.findings)) throw problem('the gate report has no findings list');
  for (const [index, row] of report.findings.entries()) {
    if (!row || typeof row.file !== 'string' || !row.file || typeof row.severity !== 'string') {
      throw problem(`finding ${index} has no file or severity`);
    }
  }
  const errorRows = report.findings.filter((row) => row.severity === 'error').length;
  if (errorRows !== report.errors) throw problem(`the error count ${report.errors} does not match ${errorRows} error findings`);
  if (report.namesNotReachingTier0 !== null && !Array.isArray(report.namesNotReachingTier0)) {
    throw problem('namesNotReachingTier0 is neither a list nor null');
  }
  return report;
}

export function errorsByFile(report) {
  const counts = new Map();
  for (const row of report.findings) {
    if (row.severity === 'error') counts.set(row.file, (counts.get(row.file) ?? 0) + 1);
  }
  return counts;
}

// `script` is the enforcer gate script; a test passes a stub to feed the proof a
// report it cannot read.
export async function runGateAtCommit({
  folder, commit, configCommit = commit, script = gateScript(),
}) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'gate-at-commit-'));
  const tree = path.join(scratch, 'tree');
  let added = false;
  try {
    // Hooks are off: a checkout hook in the app clone must not run on the proof's copy.
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '--quiet', tree, commit], {
      cwd: folder, stdio: ['ignore', 'ignore', 'pipe'],
    });
    added = true;
    if (configCommit !== commit) {
      const config = fileAt(folder, configCommit, CONFIG_FILE);
      if (config) writeFileSync(path.join(tree, CONFIG_FILE), config);
      else rmSync(path.join(tree, CONFIG_FILE), { force: true });
    }
    const run = spawnSync(process.execPath, [script, '--json', tree], {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    });
    if (run.status !== 0 && run.status !== 1) {
      const reason = (run.stderr || run.error?.message || '').trim().split('\n')[0] || `exit ${run.status}`;
      throw new Error(`enforcer gate on app commit ${short(commit)} did not run: ${reason}`);
    }
    let report;
    try {
      report = JSON.parse(run.stdout);
    } catch {
      throw new Error(`enforcer gate on app commit ${short(commit)} printed no JSON report`);
    }
    const label = `enforcer gate on app commit ${short(commit)}`;
    validateGateReport(report, label);
    if (run.status !== (report.errors ? 1 : 0)) {
      throw new Error(`${label}: exit ${run.status} does not match ${report.errors} errors; the Apply proof cannot read it`);
    }
    return report;
  } finally {
    if (added) spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: folder, stdio: 'ignore' });
    rmSync(scratch, { recursive: true, force: true });
  }
}
