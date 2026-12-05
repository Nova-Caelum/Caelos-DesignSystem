import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wrappedSample } from '../../scripts/check-template.mjs';
import { safePath } from '../lib/clean-run.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const checker = path.join(repositoryRoot, 'scripts', 'check-template.mjs');
const generatedRoot = path.join(repositoryRoot, 'generated');
// The sample recipes the catalog's template tests (tests/kind-contracts.test.mjs) check every template against:
// the hand-authored kinds' recipes, which tests/templates.test.mjs also renders, and the samples of the kinds
// template-land landed, kept in their own file so the hand-authored fixture keeps its meaning.
const handSampleFixture = path.join(repositoryRoot, 'tests/fixtures/templates/recipes.json.fixture');
const sampleFixtureFile = 'tests/fixtures/templates/engine-samples.json.fixture';
const sampleFixture = path.join(repositoryRoot, sampleFixtureFile);
const kindPattern = /^[A-Za-z][A-Za-z0-9_-]*$/u;
const tierPattern = /^0[0-5]-.*\.tokens\.json$/u;
const maxBuffer = 16 * 1024 * 1024;

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${label} could not be read as JSON: ${error.message}`);
  }
}

function resultText(result) {
  return String(result.stderr || result.stdout || '').trim();
}

function spawn(command, args) {
  return spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer,
  });
}

function operationalResult(result, label) {
  if (result.error) fail(`${label} could not start: ${result.error.message}`);
  if (result.signal) fail(`${label} stopped by ${result.signal}`);
}

function failureLines(result, fallback) {
  const detail = resultText(result);
  return detail ? detail.split('\n').filter(Boolean) : [fallback];
}

function restoreFile(file, original) {
  if (original === undefined) rmSync(file, { force: true });
  else writeFileSync(file, original);
}

function snapshotFiles(root) {
  const files = new Map();
  if (!existsSync(root)) return files;
  function visit(folder, relative = '') {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(path.join(folder, entry.name), next);
      else if (entry.isFile()) files.set(next.split(path.sep).join('/'), readFileSync(path.join(folder, entry.name)));
    }
  }
  visit(root);
  return files;
}

function restoreSnapshot(root, snapshot) {
  const current = snapshotFiles(root);
  for (const relative of current.keys()) {
    if (!snapshot.has(relative)) rmSync(path.join(root, relative), { force: true });
  }
  for (const [relative, content] of snapshot) {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

function changedFiles(before, after) {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => {
    const left = before.get(name);
    const right = after.get(name);
    return left === undefined || right === undefined || !left.equals(right);
  }).sort();
}

function identifier(value) {
  const words = value
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean);
  const name = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
  return /^\d/u.test(name) ? `Component${name}` : name;
}

function generatedFilesForKind(kind) {
  const allowed = new Set();
  const catalog = path.join(repositoryRoot, 'token_catalog');
  function visit(value, segments = []) {
    if (!object(value)) return;
    if (segments.length === 3 && value.$extensions?.['app.caelos']?.kind === kind) {
      const base = identifier(segments.at(-1));
      allowed.add(`components/${base}.tsx`);
      allowed.add(`components/${base}.css`);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (!key.startsWith('$')) visit(child, [...segments, key]);
    }
  }
  for (const name of readdirSync(catalog).filter((name) => tierPattern.test(name)).sort()) {
    visit(readJson(path.join(catalog, name), name));
  }
  return allowed;
}

function draftIdentity(draft) {
  return {
    kind: typeof draft?.kind === 'string' ? draft.kind : '(invalid)',
    action: typeof draft?.action === 'string' ? draft.action : '(invalid)',
  };
}

function draftTarget(draft) {
  if (!object(draft)) throw new Error('draft must be an object');
  if (!kindPattern.test(draft.kind ?? '')) throw new Error('kind must be a safe template kind name');
  if (draft.action !== 'new' && draft.action !== 'extend') throw new Error('action must be new or extend');
  if (typeof draft.file !== 'string') throw new Error('file must be a safe template path');
  let target;
  try {
    target = safePath(repositoryRoot, draft.file, 'draft file');
  } catch (error) {
    throw new Error(`file must be a safe template path: ${error.message}`);
  }
  const expected = path.join(repositoryRoot, 'templates', `${draft.kind}.mjs`);
  if (draft.file !== `templates/${draft.kind}.mjs` || target !== expected) {
    throw new Error(`file must be the safe template path templates/${draft.kind}.mjs`);
  }
  if (typeof draft.source !== 'string' || !draft.source) throw new Error('source must be a non-empty string');
  if (!object(draft.sample)) throw new Error('sample must be an object');
  if (draft.action === 'new' && existsSync(target)) throw new Error(`new template ${draft.kind} already exists`);
  if (draft.action === 'extend' && !existsSync(target)) throw new Error(`extended template ${draft.kind} does not exist`);
  return target;
}

function checkDraft(target, sample) {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-template-sample-'));
  try {
    const sampleFile = path.join(folder, 'sample.json');
    writeFileSync(sampleFile, `${JSON.stringify(sample, null, 2)}\n`);
    const result = spawn(process.execPath, [checker, target, '--sample', sampleFile]);
    operationalResult(result, 'template checker');
    return result.status === 0 ? [] : failureLines(result, `template checker exited ${result.status}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function processDraft(draft) {
  let target;
  try {
    target = draftTarget(draft);
  } catch (error) {
    return { failures: [error.message] };
  }

  const original = existsSync(target) ? readFileSync(target) : undefined;
  let accepted = false;
  let generatedBefore;
  let generated = [];
  try {
    writeFileSync(target, draft.source);
    const checkerFailures = checkDraft(target, draft.sample);
    if (checkerFailures.length) return { failures: checkerFailures };
    const catalogSample = draft.action === 'extend' ? catalogSamples()[draft.kind] : undefined;
    if (catalogSample) {
      const catalogFailures = checkDraft(target, catalogSample);
      if (catalogFailures.length) {
        return {
          failures: catalogFailures.map((line) => `catalog test sample for ${draft.kind} (tests/fixtures/templates): ${line}`),
        };
      }
    }

    if (draft.action === 'extend') {
      generatedBefore = snapshotFiles(generatedRoot);
      const build = spawn('npm', ['run', 'build:components']);
      operationalResult(build, 'npm run build:components');
      if (build.status !== 0) {
        return { failures: failureLines(build, `npm run build:components exited ${build.status}`) };
      }
      const generatedAfter = snapshotFiles(generatedRoot);
      const allowed = generatedFilesForKind(draft.kind);
      const changed = changedFiles(generatedBefore, generatedAfter);
      const unrelated = changed.filter((file) => !allowed.has(file));
      if (unrelated.length) {
        return { failures: unrelated.map((file) => `generated/${file} changed for another kind`) };
      }
      // Keep the kind's own regenerated output and commit it with the template,
      // so the commit is consistent and the catalog hook's generated check passes.
      generated = changed.map((file) => `generated/${file}`);
    }

    accepted = true;
    return { failures: [], generated };
  } finally {
    if (generatedBefore && !accepted) restoreSnapshot(generatedRoot, generatedBefore);
    if (!accepted) restoreFile(target, original);
  }
}

function engineSamples() {
  return existsSync(sampleFixture) ? readJson(sampleFixture, sampleFixtureFile) : {};
}

function catalogSamples() {
  const hand = existsSync(handSampleFixture) ? readJson(handSampleFixture, 'tests/fixtures/templates/recipes.json.fixture') : {};
  return { ...hand, ...engineSamples() };
}

// Record each landed new kind's sample in the catalog's test fixture, wrapped the way the checker wraps it,
// so the template tests in the commit hook check the new template against the sample it was accepted with.
// Entries are appended as text, so the hand-formatted entries above them keep their layout.
function recordSamples(landedNew) {
  if (!landedNew.length) return [];
  const samples = engineSamples();
  if (landedNew.some((draft) => Object.hasOwn(samples, draft.kind))) {
    for (const draft of landedNew) samples[draft.kind] = wrappedSample(draft.sample, draft.kind);
    writeFileSync(sampleFixture, `${JSON.stringify(samples, null, 2)}\n`);
    return [sampleFixtureFile];
  }
  const text = existsSync(sampleFixture) ? readFileSync(sampleFixture, 'utf8').trimEnd() : '{\n}';
  let body = text.slice(0, -1).trimEnd();
  for (const draft of landedNew) {
    const entry = JSON.stringify(wrappedSample(draft.sample, draft.kind), null, 2).replaceAll('\n', '\n  ');
    body += `${body.endsWith('{') ? '' : ','}\n  ${JSON.stringify(draft.kind)}: ${entry}`;
  }
  writeFileSync(sampleFixture, `${body}\n}\n`);
  readJson(sampleFixture, sampleFixtureFile);
  return [sampleFixtureFile];
}

function configuredIdentity() {
  for (const field of ['user.name', 'user.email']) {
    const result = spawn('git', ['config', '--get', field]);
    operationalResult(result, `git config ${field}`);
    if (result.status !== 0 || !result.stdout.trim()) fail('git commit identity is not configured');
  }
}

function commitLanded(jobId, landed, generated) {
  if (!landed.length) return;
  const files = [...new Set([...landed.map(({ file }) => file), ...generated])].sort();
  let result = spawn('git', ['add', '--', ...files]);
  operationalResult(result, 'git add templates');
  if (result.status !== 0) fail(`git add templates failed: ${resultText(result)}`);
  result = spawn('git', ['diff', '--cached', '--quiet', '--', ...files]);
  operationalResult(result, 'git staged template check');
  if (result.status === 0) return;
  if (result.status !== 1) fail(`git staged template check failed: ${resultText(result)}`);
  configuredIdentity();
  const kinds = [...new Set(landed.map(({ kind }) => kind))].sort().join(',');
  result = spawn('git', ['commit', '--only', '-m', `engine: ${jobId} templates ${kinds}`, '--', ...files]);
  operationalResult(result, 'git commit templates');
  if (result.status !== 0) {
    const reason = resultText(result);
    restoreFromHead(files);
    fail(`git commit templates failed: ${reason}\nThe landed templates were removed again, so the tree is as before the step`);
  }
}

// Put each path back to HEAD (or remove it when HEAD lacks it), staged and on disk,
// so a refused commit leaves nothing behind and the step can run again unchanged.
function restoreFromHead(files) {
  for (const file of files) {
    const tracked = spawn('git', ['cat-file', '-e', `HEAD:${file}`]);
    operationalResult(tracked, 'git cat-file');
    const restore = tracked.status === 0
      ? spawn('git', ['restore', '--staged', '--worktree', '--source=HEAD', '--', file])
      : spawn('git', ['rm', '-q', '--cached', '--ignore-unmatch', '--', file]);
    operationalResult(restore, 'git restore after a refused commit');
    if (tracked.status !== 0) rmSync(path.join(repositoryRoot, file), { force: true });
  }
}

export function templateLand(jobFolder) {
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const input = readJson(path.join(jobFolder, 'template-drafts.json'), 'template-drafts.json');
  if (typeof job.id !== 'string' || !job.id) fail('job.json has no id');
  if (!object(input) || !Array.isArray(input.drafts)) fail('template-drafts.json must contain a drafts array');
  const decisionsFile = path.join(jobFolder, 'kind-decisions.json');
  if (input.drafts.length === 0 && existsSync(decisionsFile)) {
    const decisions = readJson(decisionsFile, 'kind-decisions.json');
    const required = Array.isArray(decisions?.needs)
      ? decisions.needs.find(({ decision }) => /^(?:new|extend)\s/u.test(decision ?? ''))
      : undefined;
    if (required) {
      fail(
        `template-land step: template-drafts.json drafts are empty but kind-decisions.json need ${JSON.stringify(required.need)} has required decision ${JSON.stringify(required.decision)}. Next: re-run Template.`,
      );
    }
  }

  const result = { landed: [], refused: [] };
  const generated = [];
  const landedNew = [];
  for (const draft of input.drafts) {
    const identity = draftIdentity(draft);
    const outcome = processDraft(draft);
    if (outcome.failures.length) result.refused.push({ ...identity, failures: outcome.failures });
    else {
      result.landed.push({ ...identity, file: draft.file });
      generated.push(...outcome.generated);
      if (draft.action === 'new') landedNew.push(draft);
    }
  }
  commitLanded(job.id, result.landed, [...generated, ...recordSamples(landedNew)]);
  writeFileSync(path.join(jobFolder, 'template-land.json'), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'template-land' || !jobFolder) {
    fail('usage: template-land.mjs template-land --job <folder>');
  }
  templateLand(jobFolder);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runAsStep(process.argv.slice(2));
  } catch (error) {
    console.error(`template-land: ${error.message}`);
    process.exitCode = 1;
  }
}
