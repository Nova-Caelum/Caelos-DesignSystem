// The sign-off route for a job whose screen depends on no catalog draft (CLS-168, Daniel
// 2026-12-15): Daniel signs off the rebuilt screen state by state in the viewer,
// and the record lists each state he approved. A job whose screen depends on a
// draft (atelier-engine/lib/screen-drafts.mjs) is signed off by the promote
// record instead (scripts/promote.mjs).
//
// The record is the job folder's signoff.json:
//
//   {
//     "jobId": "<job id>",
//     "route": "states",
//     "status": "approved",
//     "signedAt": "<ISO time Daniel signed>",
//     "signerWords": "<Daniel's words, verbatim>",
//     "viewer": "<the viewer address he judged>",
//     "states": [{ "need": "<wireframe need id>", "state": "<state>", "approved": true }]
//   }
//
// The expected list belongs to the engine, not the record: every need in the
// job's wireframe.json, at rest ("default") and in each state it declares. The
// record must list each expected state exactly once, each approved, and nothing
// else. scripts/check-state-signoff.mjs runs this check on a job folder.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const REST_STATE = 'default';

export function expectedStates(wireframe) {
  if (!wireframe || !Array.isArray(wireframe.needs) || wireframe.needs.length === 0) {
    throw new Error('wireframe.json has no needs; the expected state list cannot be built');
  }
  const expected = [];
  for (const [index, need] of wireframe.needs.entries()) {
    if (!need || typeof need.id !== 'string' || !need.id) throw new Error(`wireframe.json need ${index} has no id`);
    const states = need.states ?? [];
    if (!Array.isArray(states) || !states.every((state) => typeof state === 'string' && state)) {
      throw new Error(`wireframe.json need ${need.id} has a states field that is not a list of names`);
    }
    for (const state of [REST_STATE, ...states.filter((state) => state !== REST_STATE)]) {
      expected.push({ need: need.id, state });
    }
  }
  return expected;
}

const label = ({ need, state }) => `${need} ${state}`;
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export function isStateRecord(record) {
  return record?.route === 'states';
}

// Returns the problems, each naming the field or the need and state. An empty
// list is a valid sign-off.
export function stateSignoffProblems(record, { jobId, wireframe }) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['the sign-off is not a JSON object'];
  const problems = [];
  if (record.route !== 'states') problems.push(`route is ${JSON.stringify(record.route)}, not "states"`);
  if (record.status !== 'approved') problems.push(`status is ${JSON.stringify(record.status)}, not "approved"`);
  if (record.jobId !== jobId) problems.push(`jobId ${JSON.stringify(record.jobId)} is not job ${jobId}`);
  if (!Number.isFinite(Date.parse(record.signedAt))) problems.push('signedAt is not a valid time');
  if (!text(record.signerWords)) problems.push('signerWords is empty: record Daniel\'s words verbatim');
  if (!text(record.viewer)) problems.push('viewer is empty: name the viewer address Daniel judged');
  if (!Array.isArray(record.states) || record.states.length === 0) {
    problems.push('states is empty: list each state Daniel approved');
    return problems;
  }
  let expected;
  try {
    expected = expectedStates(wireframe);
  } catch (error) {
    return [...problems, error.message];
  }
  const wanted = new Set(expected.map(label));
  const seen = new Set();
  for (const [index, entry] of record.states.entries()) {
    if (!entry || !text(entry.need) || !text(entry.state)) {
      problems.push(`states[${index}] has no need or state`);
      continue;
    }
    const name = label(entry);
    if (seen.has(name)) problems.push(`${name} is listed twice`);
    seen.add(name);
    if (!wanted.has(name)) problems.push(`${name} is not a state in the job wireframe`);
    if (entry.approved !== true) problems.push(`${name} is not approved`);
  }
  for (const entry of expected) {
    if (!seen.has(label(entry))) problems.push(`${label(entry)} is not in the sign-off`);
  }
  return problems;
}

// The same check on a job folder: its wireframe.json gives the expected states.
export function jobStateSignoffProblems(jobFolder, record, jobId) {
  let wireframe;
  try {
    wireframe = JSON.parse(readFileSync(path.join(jobFolder, 'wireframe.json'), 'utf8'));
  } catch (error) {
    return [`wireframe.json cannot be read: ${error.message}`];
  }
  return stateSignoffProblems(record, { jobId, wireframe });
}
