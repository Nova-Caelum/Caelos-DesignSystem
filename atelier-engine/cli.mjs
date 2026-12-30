#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { jobFoldersUnder, recomputeCrossJobEvidence } from './lib/evidence.mjs';
import { MESSAGE, asks, confirmAnswers } from './lib/confirm.mjs';
import { readEvents } from './lib/events.mjs';
import { executeStep, rewindJob, runJob } from './lib/run.mjs';

function usage() {
  return 'usage: ae run --job <folder> [--model <id> | --model replay:<job folder>] | ae rewind --job <folder> --to <step> | ae confirm --job <folder> <n>=<answer> ... | ae try (--screen <app-relative path> --observe <file> [--target <app-relative path>]... | --brief <file>) --platform <mobile|desktop|shared> --id <job id> --jobs-root <folder> --app-repo <folder> --app-commit <sha> [--behaviours <file>] [--reference <folder>] [--model <id>] [--runs-root <folder>] | ae try --resume --id <job id> --jobs-root <folder> [--runs-root <folder>] [--model <id>] | ae step <name> --job <folder> [--model <id> | --model replay:<job folder>] | ae lint-recipes [<card id>] [--base <ref>] [--candidate <checkout>] [--git-root <repository>] [--agent <name>] [--session <id>] | ae lint-recipes --report | ae evidence (--job <folder> ... | --jobs-root <folder>) --evidence <folder>';
}

function rewindSettings(args) {
  if (args.length !== 4) throw Object.assign(new Error(usage()), { exitCode: 2 });
  const settings = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!['--job', '--to'].includes(flag) || !value || value.startsWith('--') || settings.has(flag)) {
      throw Object.assign(new Error(usage()), { exitCode: 2 });
    }
    settings.set(flag, value);
  }
  if (!settings.has('--job') || !settings.has('--to')) {
    throw Object.assign(new Error(usage()), { exitCode: 2 });
  }
  return { folder: settings.get('--job'), step: settings.get('--to') };
}

function confirmSettings(args) {
  if (args[0] !== '--job' || !args[1] || args[1].startsWith('--') || args.length < 3) {
    throw Object.assign(new Error(usage()), { exitCode: 2 });
  }
  return { folder: args[1], assignments: args.slice(2) };
}

function trySettings(args) {
  const allowed = new Map([
    ['--screen', 'screen'],
    ['--brief', 'brief'],
    ['--id', 'id'],
    ['--jobs-root', 'jobsRoot'],
    ['--app-repo', 'appRepository'],
    ['--app-commit', 'appCommit'],
    ['--behaviours', 'behaviours'],
    ['--reference', 'reference'],
    ['--observe', 'observe'],
    ['--model', 'model'],
    ['--runs-root', 'runsRoot'],
    ['--platform', 'platform'],
  ]);
  const settings = {};
  for (let index = 0; index < args.length;) {
    const flag = args[index];
    if (flag === '--resume') {
      if (settings.resume) throw Object.assign(new Error(usage()), { exitCode: 2 });
      settings.resume = true;
      index += 1;
      continue;
    }
    const value = args[index + 1];
    // Repeatable: each Apply target file, written to job.targets (CLS-163).
    if (flag === '--target') {
      if (!value || value.startsWith('--')) throw Object.assign(new Error(usage()), { exitCode: 2 });
      (settings.targets ??= []).push(value);
      index += 2;
      continue;
    }
    const field = allowed.get(flag);
    if (!field || !value || value.startsWith('--') || Object.hasOwn(settings, field)) {
      throw Object.assign(new Error(usage()), { exitCode: 2 });
    }
    settings[field] = value;
    index += 2;
  }
  const freshOnly = ['screen', 'brief', 'appRepository', 'appCommit', 'behaviours', 'reference', 'observe', 'targets', 'platform'];
  const invalidResume = settings.resume && freshOnly.some((field) => Object.hasOwn(settings, field));
  const missingFresh = !settings.resume && (!settings.appRepository || !settings.appCommit);
  if (!settings.id || !settings.jobsRoot || invalidResume || missingFresh) {
    throw Object.assign(new Error(usage()), { exitCode: 2 });
  }
  return settings;
}

function runSettings(args) {
  let folder = null;
  let model;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!value || (flag !== '--job' && flag !== '--model')) {
      const error = new Error(usage());
      error.exitCode = 2;
      throw error;
    }
    if (flag === '--job' && folder === null) folder = value;
    else if (flag === '--model' && model === undefined) model = value;
    else {
      const error = new Error(usage());
      error.exitCode = 2;
      throw error;
    }
  }
  if (!folder) {
    const error = new Error(usage());
    error.exitCode = 2;
    throw error;
  }
  return { folder, model };
}

function evidenceFolders(args) {
  const jobs = [];
  let jobsRoot = null;
  let evidenceFolder = null;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!value) throw Object.assign(new Error(usage()), { exitCode: 2 });
    if (flag === '--job') jobs.push(path.resolve(value));
    else if (flag === '--jobs-root') jobsRoot = path.resolve(value);
    else if (flag === '--evidence') evidenceFolder = path.resolve(value);
    else throw Object.assign(new Error(usage()), { exitCode: 2 });
  }
  if (jobsRoot && jobs.length) throw Object.assign(new Error(usage()), { exitCode: 2 });
  const jobFolders = jobsRoot ? jobFoldersUnder(jobsRoot) : jobs;
  if (!jobFolders.length || !evidenceFolder) throw Object.assign(new Error(usage()), { exitCode: 2 });
  return { jobFolders, evidenceFolder };
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'improve') {
    if (args.length !== 2 || args[0] !== '--job') throw Error('usage: ae improve --job <folder> < events.json');
    const { capture } = await import('./lib/openeasel-improve.mjs');
    const { outsideVault } = await import('./lib/openeasel-package.mjs');
    console.log(JSON.stringify(capture(outsideVault(args[1]), JSON.parse(readFileSync(0, 'utf8')))));
  } else if (command === 'investigate') {
    if (args.length !== 2 || args[0] !== '--job') throw Error('usage: ae investigate --job <folder> < request.json');
    const { investigate } = await import('./lib/openeasel-investigate.mjs');
    const result = await investigate(args[1], JSON.parse(readFileSync(0,'utf8')));
    console.log(JSON.stringify(result));
    if (['held','blocked','exhausted'].includes(result.phase)) process.exitCode = 1;
  } else if (command === 'workflow') {
    if (args.length !== 2 || args[0] !== '--job') throw Error('usage: ae workflow --job <folder> < request.json');
    const { workflow } = await import('./lib/openeasel-workflow.mjs');
    const input = JSON.parse(readFileSync(0, 'utf8'));
    if (!['start','resume','status','cancel'].includes(input.action ?? 'start')) throw Error('invalid workflow action');
    const state = await workflow(args[1], input);
    console.log(JSON.stringify(state));
    process.exitCode = ['held','cancelled'].includes(state.phase) ? 2 : 0;
  } else if (command === 'cascade') {
    if (args.length) throw Error('usage: ae cascade < request.json');
    const { observeCascade } = await import('./lib/openeasel-cascade.mjs');
    const result = await observeCascade(JSON.parse(readFileSync(0, 'utf8')));
    console.log(JSON.stringify(result));
    process.exitCode = result.gaps.length ? 2 : 0;
  } else if (command === 'guide') {
    if (args.length !== 2 || args[0] !== '--job') throw Error('usage: ae guide --job <folder> < request.json');
    const { guide } = await import('./lib/guide.mjs');
    const { job, command: action } = JSON.parse(readFileSync(0, 'utf8'));
    const { outsideVault } = await import('./lib/openeasel-package.mjs');
    const { observe } = await import('./lib/openeasel-observe.mjs');
    const folder = outsideVault(args[1]);
    const result = await guide(path.join(folder, 'guide'), job, action);
    if (action.action !== 'status' || result.restored) observe(folder, command, { job }, result);
    console.log(JSON.stringify(result));
    if (['held', 'blocked', 'exhausted'].includes(result.phase)) process.exitCode = 1;
  } else if (command === 'run') {
    const { folder, model } = runSettings(args);
    const result = runJob(folder, { model });
    const confirmation = path.join(path.resolve(folder), MESSAGE);
    const pause = readEvents(path.resolve(folder)).filter(({ kind }) => kind === 'run.pause').at(-1);
    if (!result.complete && asks(pause?.step) && existsSync(confirmation)) {
      process.stdout.write(readFileSync(confirmation, 'utf8'));
    } else console.log(JSON.stringify(result));
  } else if (command === 'rewind') {
    const { folder, step } = rewindSettings(args);
    console.log(JSON.stringify(rewindJob(folder, step)));
  } else if (command === 'confirm') {
    const { folder, assignments } = confirmSettings(args);
    process.stdout.write(await confirmAnswers(folder, assignments));
  } else if (command === 'try') {
    const { tryJob } = await import('./lib/try.mjs');
    console.log(JSON.stringify(tryJob(trySettings(args))));
  } else if (command === 'step') {
    const [name, ...rest] = args;
    if (!name) {
      const error = new Error(usage());
      error.exitCode = 2;
      throw error;
    }
    const { folder, model } = runSettings(rest);
    console.log(JSON.stringify(executeStep(name, folder, { model })));
  } else if (['inventory', 'extract', 'survey', 'analyze', 'match', 'integrate', 'convert', 'lint', 'generate'].includes(command)) {
    const job = args[0] === '--job' && args[1] ? args.splice(0, 2)[1] : null;
    const human = command === 'lint' && args.length === 1 && args[0] === '--human';
    if (args.length && !human) throw Object.assign(Error('usage: ae ' + command + ' < request.json'), { exitCode: 2 });
    try {
      const input = JSON.parse(readFileSync(0, 'utf8'));
      const mod = await import('./lib/openeasel-' + (command === 'extract' ? 'closure' : command) + '.mjs');
      const result = command === 'lint' && ['delivery','recipe'].includes(input.type)
        ? (await import('./lib/openeasel-audit.mjs')).audit(input) : await mod[command](input);
      if (command === 'extract') result.status = result.gaps.length ? 'incomplete' : 'draft';
      if (command === 'inventory') {
        const replay = mod.verifyInventory(input, result);
        result.status = replay.ok ? 'clean' : 'incomplete';
        result.replay = replay;
      }
      if (job) {
        const { observe } = await import('./lib/openeasel-observe.mjs');
        observe(job, command, input, result);
      }
      console.log(human ? mod.formatLint(result) : JSON.stringify(result));
      process.exitCode = { clean: 0, failed: 1, incomplete: 2 }[result.status] ?? 2;
    } catch (error) {
      console.log(JSON.stringify({ status: 'incomplete', command, error: error.message }));
      process.exitCode = 2;
    }
  } else if (command === 'lint-recipes') {
    const { lintRecipes } = await import('./lib/lint-recipes.mjs');
    process.exitCode = lintRecipes(args);
  } else if (command === 'evidence') {
    console.log(JSON.stringify(await recomputeCrossJobEvidence(evidenceFolders(args))));
  } else {
    const error = new Error(usage());
    error.exitCode = 2;
    throw error;
  }
} catch (error) {
  if (error.passthrough) process.stderr.write(error.passthrough);
  console.error(error.message);
  if (error.summary) console.error(JSON.stringify(error.summary));
  process.exitCode = error.exitCode ?? 1;
}
