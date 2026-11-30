#!/usr/bin/env node
// Scores each model on each design-engine capability from the run folders the eval kit leaves on disk.
//
//   node scripts/score-capabilities.mjs --runs <runs folder> --out <report file>
//        [--arrangement-scores <file>] [--exclude-models <name,name>] [--capabilities <name,name>]
//
// A run folder is named <time>__<eval>__<setup> and holds run.json and rows.jsonl. Only folders whose eval
// name starts with `design-engine-` are read (an unreadable one is refused, never skipped); other evals'
// folders and `validate__` folders are ignored. A row whose task is `<anything>/design-engine-<capability>`
// is one run of that capability. A row with an error was not measured. The first three measured runs per model and capability count, in folder-name
// order, so a later pass cannot hide an earlier failure.
//
// The arrangement scores file is `{"scores": [{"run": "<run folder name>", "passed": true}]}`. A Craft run
// passes only when its machine-checked share passed (reward 1) and its arrangement score passed. A Craft run
// with no arrangement score is not passing and leaves the capability incomplete.
//
// `--exclude-models` is a comma-separated list; a model is excluded when its name contains one of the
// entries, ignoring case. Excluded models are still reported; they never decide
// `every_capability_has_non_opus_3_of_3`. `--capabilities` names the capabilities the field requires
// (default: match,craft).
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_RUNS = 3;
const DEFAULT_CAPABILITIES = ['match', 'craft'];

class Refusal extends Error {
  constructor(reason, next) {
    super(`${reason}\nNext: ${next}`);
  }
}

function parseArgs(argv) {
  const known = new Set(['--runs', '--out', '--arrangement-scores', '--exclude-models', '--capabilities']);
  const args = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!known.has(flag) || argv[index + 1] === undefined) {
      throw new Refusal(`Unknown or incomplete argument "${flag}".`, `use only ${[...known].join(', ')}, each followed by a value.`);
    }
    args[flag.slice(2)] = argv[index + 1];
  }
  for (const required of ['runs', 'out']) {
    if (!args[required]) throw new Refusal(`The --${required} argument is missing.`, `pass --${required} <path>; see the header of this script.`);
  }
  return args;
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Refusal(`Cannot read ${what} ${file}: ${error.message}`, 'repair or remove that file, then run again. It was not skipped.');
  }
}

function readRows(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Refusal(`Cannot read ${file}: ${error.message}`, 'restore the run folder or remove it, then run again.');
  }
  return text.split('\n').flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch (error) {
      throw new Refusal(`Cannot parse ${file} line ${index + 1}: ${error.message}`, 'repair or remove that file, then run again. It was not skipped.');
    }
  });
}

function readArrangement(file) {
  if (!file) return new Map();
  const data = readJson(file, 'the arrangement scores file');
  if (!Array.isArray(data?.scores) || data.scores.some((entry) => typeof entry?.run !== 'string' || typeof entry?.passed !== 'boolean')) {
    throw new Refusal(`${file} is not {"scores": [{"run": "<run folder name>", "passed": true|false}]}.`, 'fix the file to that shape, then run again.');
  }
  return new Map(data.scores.map((entry) => [entry.run, entry.passed]));
}

function collectRuns(runsDir) {
  let entries;
  try {
    if (!statSync(runsDir).isDirectory()) throw new Error('not a folder');
    entries = readdirSync(runsDir).sort();
  } catch {
    throw new Refusal(`The runs folder ${runsDir} does not exist or is not a folder.`, 'pass the folder the eval kit wrote its run folders to (it holds one folder per run), or run the evals first.');
  }
  const collected = [];
  for (const name of entries) {
    const dir = path.join(runsDir, name);
    // Run folders are named <time>__<eval>__<setup>. Folders of other evals share the data folder and are not this script's business.
    if (name.startsWith('validate__') || !name.split('__')[1]?.startsWith('design-engine-') || !statSync(dir).isDirectory()) continue;
    const run = readJson(path.join(dir, 'run.json'), 'run.json');
    const rows = readRows(path.join(dir, 'rows.jsonl'));
    rows.forEach((row) => {
      const capability = /(?:^|\/)design-engine-([a-z0-9-]+)$/.exec(String(row.task ?? ''))?.[1];
      if (capability) collected.push({ run: name, setup: run.setup ?? null, capability, model: row.model ?? run.model, row });
    });
  }
  return collected;
}

function judgeRun({ run, setup, capability, row }, arrangement) {
  const machine = row.reward === 1;
  const entry = { run, setup, reward: row.reward, outcome: row.outcome ?? null };
  if (capability !== 'craft') return { ...entry, passed: machine };
  const arranged = arrangement.has(run) ? arrangement.get(run) : null;
  return { ...entry, machine_checked_passed: machine, arrangement_passed: arranged, passed: machine && arranged === true };
}

function judgeCapability(measured, available) {
  const runs = measured.slice(0, REQUIRED_RUNS);
  const pending = runs.some((run) => run.machine_checked_passed === true && run.arrangement_passed === null);
  const definitelyFailed = runs.some((run) => run.passed === false && !(run.machine_checked_passed === true && run.arrangement_passed === null));
  let status = 'passed';
  if (runs.length < REQUIRED_RUNS) status = 'incomplete';
  else if (definitelyFailed) status = 'failed';
  else if (pending) status = 'incomplete';
  return { status, all_three_passed: status === 'passed', measured_runs: measured.length, runs_available: available, runs };
}

function score({ runsDir, arrangementFile, exclude = [], capabilities = DEFAULT_CAPABILITIES }) {
  const arrangement = readArrangement(arrangementFile);
  const collected = collectRuns(runsDir);
  const byModel = new Map();
  for (const item of collected) {
    if (!byModel.has(item.model)) byModel.set(item.model, new Map());
    const perCapability = byModel.get(item.model);
    if (!perCapability.has(item.capability)) perCapability.set(item.capability, { measured: [], available: 0 });
    const bucket = perCapability.get(item.capability);
    bucket.available += 1;
    if (item.row.error == null && typeof item.row.reward === 'number') bucket.measured.push(judgeRun(item, arrangement));
  }

  const models = {};
  for (const model of [...byModel.keys()].sort()) {
    const perCapability = byModel.get(model);
    const excluded = exclude.some((token) => model.toLowerCase().includes(token.toLowerCase()));
    models[model] = { excluded_from_field: excluded };
    for (const capability of [...new Set([...capabilities, ...perCapability.keys()])].sort()) {
      const { measured = [], available = 0 } = perCapability.get(capability) ?? {};
      models[model][capability] = judgeCapability(measured, available);
    }
  }

  const field = capabilities.every((capability) => Object.values(models)
    .some((model) => !model.excluded_from_field && model[capability]?.status === 'passed'));
  return {
    every_capability_has_non_opus_3_of_3: field,
    required_capabilities: capabilities,
    excluded_models: exclude,
    required_runs: REQUIRED_RUNS,
    models,
  };
}

function split(list) {
  return list ? list.split(',').map((item) => item.trim()).filter(Boolean) : undefined;
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const report = score({
      runsDir: path.resolve(args.runs),
      arrangementFile: args['arrangement-scores'] && path.resolve(args['arrangement-scores']),
      exclude: split(args['exclude-models']) ?? [],
      capabilities: split(args.capabilities) ?? DEFAULT_CAPABILITIES,
    });
    mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
    writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`Wrote ${args.out}: every_capability_has_non_opus_3_of_3 = ${report.every_capability_has_non_opus_3_of_3}\n`);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stderr.write(`Refused: ${error.message}\n`);
    process.exit(2);
  }
}

main();
