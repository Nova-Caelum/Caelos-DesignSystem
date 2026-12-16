// Usage: node scripts/check-state-signoff.mjs --job <job folder> [--record <signoff.json>]
//
// Checks the state-by-state sign-off of a job whose screen depends on no catalog draft
// (CLS-168). The record shape and the rules are in
// atelier-engine/lib/state-signoff.mjs. Prints the expected states and the
// problems as JSON. Exit 0 when the record is valid, 1 when it has problems,
// 2 when the job folder or the record cannot be read.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expectedStates, stateSignoffProblems } from '../atelier-engine/lib/state-signoff.mjs';

const usage = 'usage: node scripts/check-state-signoff.mjs --job <job folder> [--record <signoff.json>]';

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} (${file}) cannot be read as JSON: ${error.message}`);
  }
}

try {
  const jobFolder = option('--job');
  if (!jobFolder) throw new Error(usage);
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const wireframe = readJson(path.join(jobFolder, 'wireframe.json'), 'wireframe.json');
  const record = readJson(option('--record') ?? path.join(jobFolder, 'signoff.json'), 'sign-off record');
  const problems = stateSignoffProblems(record, { jobId: job.id, wireframe });
  console.log(JSON.stringify({
    job: job.id,
    expected: expectedStates(wireframe).map(({ need, state }) => `${need} ${state}`),
    problems,
    valid: problems.length === 0,
  }, null, 2));
  process.exitCode = problems.length ? 1 : 0;
} catch (error) {
  console.error(`check-state-signoff: ${error.message}`);
  process.exitCode = 2;
}
