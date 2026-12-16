import { execFileSync } from 'node:child_process';
import {
  existsSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PLATFORMS } from './catalog-platform.mjs';

export const engineRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const repositoryRoot = path.dirname(engineRoot);
export const chainsRoot = path.join(engineRoot, 'chains');

const chainNamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(file, label = file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} does not exist; create it and try again`);
    throw new Error(`${label} cannot be read; fix its permissions and try again`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} is not valid JSON; fix the file and try again`);
  }
}

function nonEmptyStrings(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim());
}

function safeRelative(value, label) {
  if (typeof value !== 'string' || !value.trim() || path.isAbsolute(value)) {
    throw new Error(`${label} must be a non-empty relative path; fix the chain`);
  }
  const normalized = path.normalize(value);
  if (normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`${label} must stay inside its root; fix the chain`);
  }
}

export function validateChain(chain, label = 'chain') {
  if (!object(chain)) throw new Error(`${label} must be an object; fix the chain`);
  if (typeof chain.chain !== 'string' || !chainNamePattern.test(chain.chain)) {
    throw new Error(`${label} has an invalid chain name; use letters, numbers, dashes, or underscores`);
  }
  if (!Array.isArray(chain.steps) || chain.steps.length === 0) {
    throw new Error(`${label} must contain at least one step; fix the chain`);
  }
  if (chain.commit !== undefined && (typeof chain.commit !== 'string' || !/^[0-9a-f]{40}$/.test(chain.commit))) {
    throw new Error(`${label} has an invalid commit; restore the recorded chain snapshot`);
  }

  const names = new Set();
  for (const [index, row] of chain.steps.entries()) {
    const rowLabel = `${label} step ${index + 1}`;
    if (!object(row)) throw new Error(`${rowLabel} must be an object; fix the chain`);
    if (typeof row.step !== 'string' || !chainNamePattern.test(row.step)) {
      throw new Error(`${rowLabel} has an invalid step name; fix the chain`);
    }
    if (names.has(row.step)) throw new Error(`${label}: duplicate step name ${row.step}; give every step a unique name`);
    names.add(row.step);
    if (!['script', 'model'].includes(row.kind)) {
      throw new Error(`${rowLabel} kind must be script or model; fix the chain`);
    }
    if (row.kind === 'script') {
      safeRelative(row.script, `${rowLabel} script`);
      if (!row.script.endsWith('.mjs')) throw new Error(`${rowLabel} script must name an .mjs file; fix the chain`);
    } else {
      safeRelative(row.instructions, `${rowLabel} instructions`);
      safeRelative(row.schema, `${rowLabel} schema`);
      if (!row.instructions.endsWith('.md')) throw new Error(`${rowLabel} instructions must name a .md file; fix the chain`);
      if (!row.schema.endsWith('.json')) throw new Error(`${rowLabel} schema must name a .json file; fix the chain`);
    }
    if (!nonEmptyStrings(row.inputs)) throw new Error(`${rowLabel} inputs must be a string list; fix the chain`);
    if (!nonEmptyStrings(row.outputs) || row.outputs.length === 0) {
      throw new Error(`${rowLabel} outputs must be a non-empty string list; fix the chain`);
    }
    if (new Set(row.inputs).size !== row.inputs.length || new Set(row.outputs).size !== row.outputs.length) {
      throw new Error(`${rowLabel} repeats an input or output; remove the duplicate`);
    }
    for (const input of row.inputs) safeRelative(input, `${rowLabel} input`);
    for (const output of row.outputs) safeRelative(output, `${rowLabel} output`);
    if (row.check !== 'npm run check:catalog') {
      throw new Error(`${rowLabel} check must be npm run check:catalog; restore the repository check`);
    }
    if (row.generator !== undefined && row.generator !== 'openeasel') {
      throw new Error(`${rowLabel} generator must be openeasel; remove it for a row that always runs`);
    }
  }
  for (const [index, row] of chain.steps.entries()) {
    if (row.openeasel !== undefined) validateOpenEaselRow(row, `${label} step ${index + 1}`, names);
  }
  validateOrder(chainSteps(chain, 'templates'), label);
  if (switchable(chain)) validateChain({ chain: chain.chain, steps: chainSteps(chain, 'openeasel') }, `${label} with the switch on`);
  return chain;
}

// How a row runs when job.json selects OpenEasel generation. `openeasel` replaces the
// fields it names (a new kind drops the old kind's fields) and `after` moves the row
// behind another step. A row that sets "generator": "openeasel" runs only then.
const rowFields = ['kind', 'script', 'instructions', 'schema', 'inputs', 'outputs'];
const switchable = (chain) => chain.steps.some((row) => row.openeasel !== undefined || row.generator !== undefined);
const kindFields = { script: ['script'], model: ['instructions', 'schema'] };

function validateOpenEaselRow(row, rowLabel, names) {
  const label = `${rowLabel} openeasel row`;
  const { openeasel } = row;
  if (!object(openeasel)) throw new Error(`${label} must be an object; fix the chain`);
  const unknown = Object.keys(openeasel).find((key) => ![...rowFields, 'after'].includes(key));
  if (unknown) throw new Error(`${label} has unknown field ${unknown}; keep ${rowFields.join(', ')} and after`);
  if (row.generator !== undefined) throw new Error(`${label} is on a row that runs only with the switch on; write that row whole`);
  if (openeasel.after !== undefined && (openeasel.after === row.step || !names.has(openeasel.after))) {
    throw new Error(`${label} after must name another step of the chain; fix the chain`);
  }
  if (openeasel.outputs !== undefined && openeasel.outputs.join('\n') !== row.outputs.join('\n')) {
    throw new Error(`${label} must write the step's outputs (${row.outputs.join(', ')}) so later steps read the same files`);
  }
}

// A row reads only job inputs and files an earlier row wrote.
function validateOrder(steps, label) {
  const writer = new Map();
  steps.forEach((row, index) => row.outputs.forEach((file) => writer.has(file) || writer.set(file, index)));
  for (const [index, row] of steps.entries()) {
    for (const input of row.inputs) {
      const first = writer.get(input);
      if (first > index) {
        throw new Error(`${label}: step ${row.step} reads ${input}, which step ${steps[first].step} writes later; reorder the chain`);
      }
    }
  }
}

export function readJob(folder) {
  const file = path.join(folder, 'job.json');
  const job = readJson(file, 'job.json');
  if (!object(job) || typeof job.chain !== 'string' || !chainNamePattern.test(job.chain)) {
    throw new Error('job.json must name a chain; add a valid "chain" and try again');
  }
  return job;
}

// Mobile and desktop are two interfaces with their own catalog values (Daniel,
// 2026-12-08), so a step that compares or generates values reads the job's
// platform and never guesses one.
export function jobPlatform(job) {
  const { platform } = job;
  if (platform === undefined) {
    throw new Error('job.json declares no platform. Mobile and desktop use different catalog values, so the engine never guesses: add "platform": "mobile", "desktop" or "shared" to job.json and run again');
  }
  if (!PLATFORMS.includes(platform)) {
    throw new Error(`job.json platform ${JSON.stringify(platform)} is not mobile, desktop or shared; set one of those and run again`);
  }
  return platform;
}

// The one switch: "openeasel" runs each step's OpenEasel row; absent or "templates"
// keeps today's template path.
export function jobGenerator(job) {
  const generator = job.generator ?? 'templates';
  if (!['templates', 'openeasel'].includes(generator)) {
    throw new Error(`job.json generator ${JSON.stringify(job.generator)} is not "templates" or "openeasel"; fix it, or remove it for the template path`);
  }
  return generator;
}

// The rows a job runs with the switch resolved: plain rows, so a switch-off job
// records exactly today's rows.
export function chainSteps(source, generator) {
  const on = generator === 'openeasel';
  if (on && !switchable(source)) {
    throw new Error(`chain ${source.chain} has no OpenEasel generation; remove "generator" from job.json or use a chain that has it`);
  }
  const rows = [];
  const moved = [];
  for (const { openeasel, generator: only, ...row } of source.steps) {
    if (only && !on) continue;
    if (!on || !openeasel) {
      rows.push(row);
      continue;
    }
    const { after, ...fields } = openeasel;
    const kept = fields.kind && fields.kind !== row.kind
      ? Object.fromEntries(Object.entries(row).filter(([key]) => !kindFields[row.kind].includes(key))) : row;
    const resolved = { ...kept, ...fields, check: row.check };
    if (after) moved.push({ after, row: resolved });
    else rows.push(resolved);
  }
  for (const { after, row } of moved) {
    const at = rows.findIndex(({ step }) => step === after);
    if (at < 0) throw new Error(`chain ${source.chain}: step ${row.step} runs after ${after}, which is not placed before it; list ${after} first`);
    rows.splice(at + 1, 0, row);
  }
  return rows;
}

function sourceChainPath(name) {
  return path.join(chainsRoot, `${name}.chain.json`);
}

function currentCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('cannot read the repository commit; run the engine from a Git checkout');
  }
}

// The snapshot holds plain rows: the switch is resolved once, here, so chain.json
// records which path the job runs and a switch-off snapshot equals today's.
export function materializeChain(folder, job) {
  const chainName = job.chain;
  const generator = jobGenerator(job);
  const snapshotFile = path.join(folder, 'chain.json');
  if (existsSync(snapshotFile)) {
    const snapshot = validateChain(readJson(snapshotFile, 'chain.json'), 'chain.json');
    if (snapshot.chain !== chainName) {
      throw new Error(`chain.json records ${snapshot.chain}, but job.json names ${chainName}; restore the original job`);
    }
    if (!snapshot.commit) throw new Error('chain.json has no commit; restore the recorded chain snapshot');
    if ((snapshot.generator ?? 'templates') !== generator) {
      throw new Error(`chain.json was recorded for generator ${snapshot.generator ?? 'templates'}, but job.json selects ${generator}; restore job.json or start a new job`);
    }
    return snapshot;
  }

  const sourceFile = sourceChainPath(chainName);
  if (!existsSync(sourceFile)) {
    throw new Error(`chain ${chainName} does not exist; add atelier-engine/chains/${chainName}.chain.json or fix job.json`);
  }
  const source = validateChain(readJson(sourceFile, `chain ${chainName}`), `chain ${chainName}`);
  if (source.chain !== chainName) {
    throw new Error(`chain ${chainName} declares itself as ${source.chain}; make the names match`);
  }
  const steps = chainSteps(source, generator);
  const snapshot = { chain: source.chain, commit: currentCommit(), ...(generator === 'openeasel' && { generator }), steps };
  const temporary = `${snapshotFile}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`);
  renameSync(temporary, snapshotFile);
  return snapshot;
}

export function readChainSnapshot(folder) {
  const snapshot = validateChain(readJson(path.join(folder, 'chain.json'), 'chain.json'), 'chain.json');
  if (!snapshot.commit) throw new Error('chain.json has no commit; run ae run before ae step');
  return snapshot;
}

export function resolveScript(script) {
  const absolute = path.resolve(repositoryRoot, script);
  const relative = path.relative(repositoryRoot, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`script ${script} leaves the repository; fix the chain`);
  }
  return absolute;
}
