import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  materializeChain, readChainSnapshot, readJob, repositoryRoot, resolveScript,
} from './chain.mjs';
import { createEventWriter, finishedSteps, readEvents } from './events.mjs';
import { checkCraftAnchors } from './craft-anchors.mjs';
import { assertCodexAvailable, runCodexStep } from '../adapters/codex.mjs';
import { isRefusedModel, storeEngineOutputHashes } from './evidence.mjs';
import { requireFaithfulCopy } from '../steps/faithful-copy.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));

function processFailure(result, label) {
  if (result.error) return `${label} could not start: ${result.error.message}`;
  if (result.signal) return `${label} stopped by ${result.signal}`;
  const detail = String(result.stderr || result.stdout || '').trim();
  return `${label} exited ${result.status}${detail ? `: ${detail}` : ''}`;
}

function runProcess(command, args, label, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    const error = new Error(processFailure(result, label));
    error.exitCode = result.status;
    throw error;
  }
  return result;
}

function currentHead() {
  return runProcess('git', ['rev-parse', 'HEAD'], 'current repository HEAD').stdout.trim();
}

function jobFile(folder, name) {
  return path.join(folder, name);
}

function selectedModel(explicit) {
  const value = explicit === undefined ? process.env.CAELOS_STEP_MODEL : explicit;
  return typeof value === 'string' ? value.trim() : '';
}

function isReplayModel(model) {
  return model.startsWith('replay:');
}

function replaySourceFolder(model) {
  const folder = path.resolve(model.slice('replay:'.length));
  if (!existsSync(folder)) {
    throw new Error(`source job ${folder} does not exist; pick a finished source job`);
  }
  const snapshot = path.join(folder, 'chain.json');
  if (!existsSync(snapshot)) {
    throw new Error(`source job ${folder} has no chain.json; pick a finished source job`);
  }
  readChainSnapshot(folder);
  return folder;
}

function jobId(folder) {
  const file = jobFile(folder, 'job.json');
  if (!existsSync(file)) return null;
  const id = JSON.parse(readFileSync(file, 'utf8')).id;
  return typeof id === 'string' && id ? id : null;
}

function requireAllowedModel(model) {
  if (!model) {
    throw new Error('model steps require a run setting; pass --model <id> or set CAELOS_STEP_MODEL');
  }
  if (!isReplayModel(model) && isRefusedModel(model)) throw new Error(`refused model ${model} cannot run`);
  return model;
}

function currentSnapshotPath(value) {
  return value.startsWith('engine/') ? `atelier-engine/${value.slice('engine/'.length)}` : value;
}

function runScript(name, row, jobFolder, more = []) {
  const script = resolveScript(row.script);
  if (!existsSync(script)) throw new Error(`step ${name} script ${row.script} does not exist; restore it and try again`);
  runProcess(process.execPath, [script, name, '--job', jobFolder, ...more], `step ${name}`);
}

function requireOutputs(name, row, jobFolder) {
  for (const output of row.outputs) {
    if (!existsSync(jobFile(jobFolder, output))) {
      throw new Error(`step ${name} did not write ${output}; fix the script and try again`);
    }
  }
}

export function executeStep(name, folder, options = {}) {
  const jobFolder = path.resolve(folder);
  const chain = readChainSnapshot(jobFolder);
  const snapshotRow = chain.steps.find(({ step }) => step === name);
  if (!snapshotRow) throw new Error(`step ${name} is not in chain ${chain.chain}; choose a named step`);
  const row = {
    ...snapshotRow,
    ...(snapshotRow.script ? { script: currentSnapshotPath(snapshotRow.script) } : {}),
    ...(snapshotRow.instructions ? { instructions: currentSnapshotPath(snapshotRow.instructions) } : {}),
    ...(snapshotRow.schema ? { schema: currentSnapshotPath(snapshotRow.schema) } : {}),
  };
  const previous = readEvents(jobFolder);
  const finished = finishedSteps(previous);
  if (finished.has(name)) return { skipped: true };

  for (const input of row.inputs) {
    if (!existsSync(jobFile(jobFolder, input))) {
      throw new Error(`step ${name} is missing input ${input}; fix the job input and try again`);
    }
  }
  if (row.kind === 'model') {
    // A standalone or resumed Match may see a different wireframe from the original Craft.
    if (name === 'match') {
      const craft = finished.has('craft') && previous.findLast(e => e.kind === 'node.exit' && e.node === 'craft');
      checkCraftAnchors(chain.chain, jobFolder, craft?.craft_anchors);
    }
    const requestedModel = requireAllowedModel(selectedModel(options.model));
    if (row.script) {
      runScript(name, row, jobFolder, ['--model', requestedModel]);
      requireOutputs(name, row, jobFolder);
      return { skipped: false, model: requestedModel };
    }
    if (isReplayModel(requestedModel)) {
      const sourceFolder = replaySourceFolder(requestedModel);
      const model = `replay:${sourceFolder}`;
      const copies = row.outputs.map((output) => ({
        output,
        source: jobFile(sourceFolder, output),
        target: jobFile(jobFolder, output),
      }));
      for (const copy of copies) {
        if (!existsSync(copy.source)) {
          throw new Error(`step ${name}: source job ${sourceFolder} has no ${copy.output}; run that step with a real model or pick another source`);
        }
      }
      // Model output names the job that wrote it (Integrate's jobId and draftedBy), and later steps
      // refuse another job's id, so a whole-value source id becomes this job's id. Nothing else changes.
      const sourceId = jobId(sourceFolder);
      const replayId = jobId(jobFolder);
      const from = JSON.stringify(sourceId);
      const to = JSON.stringify(replayId);
      let rewrites = 0;
      for (const copy of copies) {
        mkdirSync(path.dirname(copy.target), { recursive: true });
        if (sourceId && replayId && sourceId !== replayId && copy.output.endsWith('.json')) {
          const text = readFileSync(copy.source, 'utf8');
          rewrites += text.split(from).length - 1;
          writeFileSync(copy.target, text.replaceAll(from, to));
        } else {
          copyFileSync(copy.source, copy.target);
        }
      }
      return { skipped: false, model, jobIdRewrites: rewrites };
    }
    const reply = runCodexStep({
      gitRoot: repositoryRoot,
      baseCommit: currentHead(),
      jobFolder,
      step: row,
      model: requestedModel,
      command: process.env.CAELOS_CODEX_COMMAND || 'codex',
    });
    requireOutputs(name, row, jobFolder);
    return { skipped: false, model: reply.model };
  }
  runScript(name, row, jobFolder);
  requireOutputs(name, row, jobFolder);
  return { skipped: false };
}

function parseStepResult(output, step) {
  try {
    return JSON.parse(String(output || '').trim());
  } catch {
    throw new Error(`step ${step} did not return its machine-readable result`);
  }
}

function defaultStepRunner({ jobFolder, row, model }) {
  const modelArgs = row.kind === 'model' ? ['--model', model] : [];
  const processResult = runProcess(
    process.execPath, [cli, 'step', row.step, '--job', jobFolder, ...modelArgs], `step ${row.step}`,
  );
  return parseStepResult(processResult.stdout, row.step);
}

// The engine code cannot change inside a run, and every engine commit ran the whole suite in the
// pre-commit hook, so the check after each step skips the engine tests (out loud) and keeps the catalog checks.
const engineUnchangedInRun = 'engine code does not change inside a run; every engine commit ran the full suite in the pre-commit hook';

function defaultCatalogCheck() {
  runProcess('npm', ['run', 'check:catalog'], 'npm run check:catalog', {
    ...process.env,
    CAELOS_CHECK_ENGINE_SKIP: engineUnchangedInRun,
  });
}

function resumeIndex(chain, events) {
  const finished = finishedSteps(events);
  const names = new Set(chain.steps.map(({ step }) => step));
  const unknown = [...finished].find((step) => !names.has(step));
  if (unknown) throw new Error(`events.jsonl names finished step ${unknown}, which is not in chain.json; restore matching files`);
  const index = chain.steps.findIndex(({ step }) => !finished.has(step));
  return index < 0 ? chain.steps.length : index;
}

function currentPause(events) {
  const boundary = events.findLastIndex(({ kind }) => kind === 'run.start' || kind === 'run.resume');
  if (boundary < 0) return null;
  const terminal = events.slice(boundary + 1).findLast(({ kind }) => (
    kind === 'run.pause' || kind === 'run.stop' || kind === 'run.end'
  ));
  return terminal?.kind === 'run.pause' ? terminal : null;
}

export function rewindJob(folder, step) {
  const jobFolder = path.resolve(folder);
  const job = readJob(jobFolder);
  const chain = materializeChain(jobFolder, job);
  const index = chain.steps.findIndex((row) => row.step === step);
  if (index < 0) {
    throw new Error(`step ${step} is not in chain ${chain.chain}; choose a named step from chain.json and try again`);
  }
  const previous = readEvents(jobFolder);
  const pause = currentPause(previous);
  if (pause) {
    const pauseIndex = chain.steps.findIndex((row) => row.step === pause.step);
    if (pauseIndex < 0) {
      throw new Error(`run is paused at ${pause.step}, which is not in chain ${chain.chain}; restore matching files and try again`);
    }
    if (pauseIndex < index) {
      throw new Error(`run is paused at ${pause.step}, before ${step}; resume the run through ${step} before rewinding and try again`);
    }
  }
  const steps = chain.steps.slice(index).map((row) => row.step);
  createEventWriter(jobFolder, previous).emit('run.rewind', null, { step, steps });
  return { step, steps };
}

function failMessage(step, reason, folder) {
  return `step ${step} failed: ${reason}\nFix the step, its declared files, or the catalog check, then run ae run --job ${folder} again.`;
}

function verifyFinish(jobFolder, row) {
  if (row.script !== 'atelier-engine/lib/finish.mjs') return;
  const record = JSON.parse(readFileSync(jobFile(jobFolder, 'finish.json'), 'utf8'));
  if (record.status !== 'complete' || record.report?.job_passed !== true) {
    throw new Error('finish.json has no passing report. Review the evidence and rewind to finish.');
  }
}

export function runJob(folder, options = {}) {
  const stepRunner = options.stepRunner || defaultStepRunner;
  const catalogCheck = options.catalogCheck || defaultCatalogCheck;
  const harnessCheck = options.harnessCheck || assertCodexAvailable;
  const jobFolder = path.resolve(folder);
  const job = readJob(jobFolder);
  const chain = materializeChain(jobFolder, job);
  const hasModelStep = chain.steps.some(({ kind }) => kind === 'model');
  const requestedModel = hasModelStep ? requireAllowedModel(selectedModel(options.model)) : '';
  const replaySource = isReplayModel(requestedModel) ? replaySourceFolder(requestedModel) : null;
  const model = replaySource ? `replay:${replaySource}` : requestedModel;
  const previous = readEvents(jobFolder);
  const start = resumeIndex(chain, previous);
  for (const row of chain.steps.slice(0, start)) verifyFinish(jobFolder, row);
  if (start >= chain.steps.length) {
    requireFaithfulCopy(jobFolder);
    return { complete: true, resumed: true };
  }

  if (!replaySource && chain.steps.slice(start).some(({ kind }) => kind === 'model')) {
    harnessCheck({ command: process.env.CAELOS_CODEX_COMMAND || 'codex' });
  }

  const events = createEventWriter(jobFolder, previous);
  events.emit(previous.length ? 'run.resume' : 'run.start', null);

  for (const row of chain.steps.slice(start)) {
    if (replaySource && row.step === 'kind-gate') {
      const confirmation = jobFile(jobFolder, 'kind-confirm.json');
      const sourceConfirmation = jobFile(replaySource, 'kind-confirm.json');
      if (!existsSync(confirmation) && existsSync(sourceConfirmation)) {
        copyFileSync(sourceConfirmation, confirmation);
      }
    }
    if (row.step === 'finish' && job.finish) storeEngineOutputHashes(jobFolder, job.finish);
    events.emit('node.enter', row.step, row.kind === 'model' ? {
      step: row.step,
      model,
      model_source: replaySource ? 'replay' : 'run-setting',
      base: replaySource ? chain.commit : currentHead(),
    } : {});
    try {
      const stepResult = stepRunner({ jobFolder, row, model });
      verifyFinish(jobFolder, row);
      // No run ends as complete with a difference that nobody accepted, also in a chain that does not ask.
      if (row === chain.steps.at(-1)) requireFaithfulCopy(jobFolder);
      const anchors = row.step === 'craft' && checkCraftAnchors(chain.chain, jobFolder);
      catalogCheck({ jobFolder, row });
      events.emit('node.exit', row.step, {
        ...(anchors && { craft_anchors: anchors }),
        ...(stepResult?.jobIdRewrites && { replay_job_id_rewrites: stepResult.jobIdRewrites }),
      });
    } catch (error) {
      if (error.exitCode === 75) {
        events.emit('run.pause', null, { step: row.step, status: 'waiting' });
        return { complete: false, resumed: previous.length > 0 };
      }
      const message = failMessage(row.step, error.message, jobFolder);
      events.emit('node.fail', row.step, { error: message });
      events.emit('run.end', null, { status: 'failed' });
      throw new Error(message);
    }
  }
  events.emit('run.end', null, { status: 'ok' });
  return { complete: true, resumed: previous.length > 0 };
}
