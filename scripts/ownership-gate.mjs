#!/usr/bin/env node
// Run 7's gate, both halves, as one JSON verdict:
//
//   identification  score.correct against score.required, read from the job's
//                   semantic-ownership file (the installed identification run).
//   catalog-owned   owned against owned_required, recounted live from a
//                   checkout's catalog and the job's records
//                   (scripts/gap-repair-recount.mjs); never the run's own report.
//
//   node scripts/ownership-gate.mjs --ownership <semantic-ownership.json> --checkout <dir> --records <raw root>
//
// <raw root> holds semantic-scopes.json and semantic-predictions.json.
// Exit 0 when both halves pass, 1 when either fails, 2 when an input cannot be
// read or a score is missing or not an integer.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecords } from './gap-repair.mjs';
import { recount } from './gap-repair-recount.mjs';

class InputError extends Error {}

function count(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) throw new InputError(`${label} is missing or not a whole number`);
  return value;
}

export function identificationHalf(ownership, source) {
  const score = ownership?.score;
  if (!score || typeof score !== 'object') throw new InputError(`${source} has no score object`);
  const correct = count(score.correct, `${source} score.correct`);
  const required = count(score.required, `${source} score.required`);
  const denominator = count(score.denominator, `${source} score.denominator`);
  return { correct, required, denominator, passed: correct >= required, source };
}

export function catalogOwnedHalf(result, checkout) {
  const owned = count(result?.owned, 'recount owned');
  const required = count(result?.owned_required, 'recount owned_required');
  const denominator = count(result?.denominator, 'recount denominator');
  return { owned, owned_required: required, denominator, passed: owned >= required, checkout };
}

export function ownershipGate({ ownershipFile, checkout, recordsRoot }) {
  let ownership;
  try {
    ownership = JSON.parse(readFileSync(ownershipFile, 'utf8'));
  } catch (error) {
    throw new InputError(`${ownershipFile} cannot be read as JSON: ${error.message}`);
  }
  const identification = identificationHalf(ownership, ownershipFile);
  let records;
  try {
    records = readRecords(recordsRoot);
  } catch (error) {
    throw new InputError(`records in ${recordsRoot} cannot be read: ${error.message}`);
  }
  const catalogOwned = catalogOwnedHalf(recount({ checkout, records }), checkout);
  return { identification, catalog_owned: catalogOwned, passed: identification.passed && catalogOwned.passed };
}

function option(argv, name) {
  const at = argv.indexOf(name);
  if (at === -1 || !argv[at + 1]) throw new InputError(`missing ${name}`);
  return path.resolve(argv[at + 1]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const argv = process.argv.slice(2);
    const verdict = ownershipGate({
      ownershipFile: option(argv, '--ownership'), checkout: option(argv, '--checkout'), recordsRoot: option(argv, '--records'),
    });
    console.log(JSON.stringify(verdict, null, 2));
    process.exitCode = verdict.passed ? 0 : 1;
  } catch (error) {
    console.error(`ownership-gate: ${error.message}`);
    process.exitCode = 2;
  }
}
