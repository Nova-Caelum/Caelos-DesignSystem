import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadTemplates } from '../../scripts/generate-components.mjs';
import { catalogFiles, entryMatches } from './generate.mjs';

const appExtension = 'app.caelos';
const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));

class DiagnoseInputError extends Error {}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readMatch(jobFolder) {
  const file = path.join(jobFolder, 'match.json');
  let match;
  try {
    match = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new DiagnoseInputError(`match.json could not be read as JSON: ${error.message}`);
  }
  if (!object(match) || !Array.isArray(match.matches)) {
    throw new DiagnoseInputError('match.json must contain a matches array');
  }
  return match.matches;
}

function fieldValue(recipe, field) {
  let value = recipe;
  for (const segment of field.split('.')) {
    if (!object(value) || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function empty(value) {
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  if (object(value)) return Object.keys(value).length === 0;
  return value === undefined || value === null;
}

export async function diagnose({ jobFolder, catalog = catalogFiles() }) {
  const matches = readMatch(jobFolder);
  const templates = await loadTemplates(path.join(repositoryRoot, 'templates'));
  const entries = [];
  const seen = new Set();

  for (const row of matches) {
    if (!object(row) || typeof row.match !== 'string') {
      throw new DiagnoseInputError('each match.json row must name a match');
    }
    if (row.match === 'none' || row.match === 'none, new kind') continue;
    if (seen.has(row.match)) continue;
    seen.add(row.match);
    const segments = row.match.split('.');
    const found = entryMatches(catalog, segments);
    if (found.length !== 1) {
      throw new DiagnoseInputError(`${row.match} matched ${found.length} catalog entries; fix match.json or the catalog`);
    }
    const { input, entry } = found[0];
    const currentRecipe = object(entry?.$extensions?.[appExtension])
      ? structuredClone(entry.$extensions[appExtension])
      : {};
    const kind = typeof currentRecipe.kind === 'string' ? currentRecipe.kind : null;
    const template = kind === null ? null : templates.get(kind);
    const requiredFields = template ? [...template.requiredFields] : null;
    const needsKind = kind === null;
    const unknownKind = kind !== null && !template;
    entries.push({
      entry: row.match,
      tier: input.tier,
      kind,
      requiredFields,
      missingFields: requiredFields?.filter((field) => empty(fieldValue(currentRecipe, field))) ?? null,
      needsKind,
      ...(unknownKind ? { unknownKind: true } : {}),
      currentRecipe,
    });
  }

  const result = {
    entries,
    templates: Object.fromEntries(
      [...templates].map(([kind, template]) => [kind, [...template.requiredFields]]),
    ),
  };
  writeFileSync(
    path.join(jobFolder, 'recipe-requirements.json'),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  return result;
}

async function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'diagnose' || !jobFolder) {
    throw new DiagnoseInputError('arguments are invalid; use diagnose --job <folder>');
  }
  await diagnose({ jobFolder: path.resolve(jobFolder) });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await runAsStep(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`diagnose: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
