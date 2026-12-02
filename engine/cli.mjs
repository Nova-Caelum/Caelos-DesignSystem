#!/usr/bin/env node

import path from 'node:path';

import { jobFoldersUnder, recomputeCrossJobEvidence } from './lib/evidence.mjs';
import { executeStep, runJob } from './lib/run.mjs';
import { tryJob } from './lib/try.mjs';

function usage() {
  return 'usage: engine run --job <folder> [--model <id>] | engine try (--screen <app-relative path> | --brief <file>) --id <job id> --jobs-root <folder> --app-repo <folder> --app-commit <sha> [--behaviours <file>] [--reference <folder>] [--model <id>] [--runs-root <folder>] | engine step <name> --job <folder> [--model <id>] | engine evidence (--job <folder> ... | --jobs-root <folder>) --evidence <folder>';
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
    ['--model', 'model'],
    ['--runs-root', 'runsRoot'],
  ]);
  const settings = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    const field = allowed.get(flag);
    if (!field || !value || value.startsWith('--') || Object.hasOwn(settings, field)) {
      throw Object.assign(new Error(usage()), { exitCode: 2 });
    }
    settings[field] = value;
  }
  if (!settings.id || !settings.jobsRoot || !settings.appRepository || !settings.appCommit) {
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
  if (command === 'run') {
    const { folder, model } = runSettings(args);
    console.log(JSON.stringify(runJob(folder, { model })));
  } else if (command === 'try') {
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
  } else if (command === 'evidence') {
    console.log(JSON.stringify(await recomputeCrossJobEvidence(evidenceFolders(args))));
  } else {
    const error = new Error(usage());
    error.exitCode = 2;
    throw error;
  }
} catch (error) {
  console.error(error.message);
  if (error.summary) console.error(JSON.stringify(error.summary));
  process.exitCode = error.exitCode ?? 1;
}
