import {
  existsSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadTemplates } from '../../scripts/generate-components.mjs';
import { cardNeeds, knownComponents } from '../lib/card-needs.mjs';
import { jobPlatform } from '../lib/chain.mjs';
import { isScopedLocator, scopedLocatorProblem } from '../lib/craft-anchors.mjs';
import { partsVocabulary, roleCoverage, roles, statesFor } from '../lib/kind-vocabulary.mjs';
import { catalogFiles, entryMatches } from './generate.mjs';

const appExtension = 'app.caelos';
const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));

class DiagnoseInputError extends Error {}

const roleVocabulary = roles();
const roleSet = new Set(roleVocabulary);
const abstractRoles = new Set(
  roleCoverage({ templates: new Map(), catalog: { entries: [] } })
    .filter(({ status }) => status === 'abstract')
    .map(({ role }) => role),
);
const concreteRoles = roleVocabulary.filter((role) => !abstractRoles.has(role));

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

function readJson(jobFolder, name) {
  try {
    return JSON.parse(readFileSync(path.join(jobFolder, name), 'utf8'));
  } catch (error) {
    throw new DiagnoseInputError(`${name} could not be read as JSON: ${error.message}`);
  }
}

function observedPairs(behaviours) {
  if (!object(behaviours) || !Array.isArray(behaviours.lines)) {
    throw new DiagnoseInputError('behaviours.json field "lines" must be an array; fix behaviours.json');
  }
  return new Set(behaviours.lines.flatMap((line) => Array.isArray(line?.steps) ? line.steps : [])
    .filter((step) => typeof step?.role === 'string' && typeof step?.name === 'string')
    .map((step) => JSON.stringify([step.role, step.name])));
}

function validateNeedSignatures(jobFolder, templates) {
  const wireframe = readJson(jobFolder, 'wireframe.json');
  if (!object(wireframe) || !Array.isArray(wireframe.needs)) {
    throw new DiagnoseInputError('wireframe.json field "needs" must be an array; fix wireframe.json');
  }
  const behavioursFile = path.join(jobFolder, 'behaviours.json');
  const behaviours = existsSync(behavioursFile) ? readJson(jobFolder, 'behaviours.json') : null;
  const pairs = behaviours === null ? null : observedPairs(behaviours);
  const behaviourParts = new Set(Array.isArray(behaviours?.parts) ? behaviours.parts : []);
  const needsById = new Map();
  for (const [index, need] of wireframe.needs.entries()) {
    const id = need?.id;
    if (typeof id === 'string' && needsById.has(id)) {
      throw new DiagnoseInputError(
        `diagnose step: wireframe.json has duplicate need id ${JSON.stringify(id)} at needs[${index}]. Next: re-run Craft.`,
      );
    }
    needsById.set(id, need);
  }
  const allowedParts = new Set(partsVocabulary(templates));

  for (const [index, need] of wireframe.needs.entries()) {
    const name = typeof need?.id === 'string' && need.id ? need.id : `needs[${index}]`;
    const label = `need ${JSON.stringify(name)}`;
    if (need?.role === 'generic') {
      throw new DiagnoseInputError(
        `${label} field "role" is "generic"; use "visual", a semantic role, partOf, or markup`,
      );
    }
    if (!object(need) || typeof need.role !== 'string' || !roleSet.has(need.role)) {
      throw new DiagnoseInputError(
        `${label} field "role" is ${JSON.stringify(need?.role)}; allowed values: ${concreteRoles.join(', ')}`,
      );
    }
    if (abstractRoles.has(need.role)) {
      throw new DiagnoseInputError(
        `${label} field "role" is abstract (${JSON.stringify(need.role)}); choose a concrete WAI-ARIA role`,
      );
    }
    const invalidPart = Array.isArray(need.parts)
      ? need.parts.find((part) => !allowedParts.has(part))
      : need.parts;
    if (!Array.isArray(need.parts) || invalidPart !== undefined) {
      throw new DiagnoseInputError(
        `${label} field "parts" contains ${JSON.stringify(invalidPart)} outside the template parts vocabulary; move it to "newParts"`,
      );
    }
    if (need.partOf !== undefined) {
      if (need.partOf === need.id) {
        throw new DiagnoseInputError(`${label} field "partOf" cannot name itself`);
      }
      if (!needsById.has(need.partOf)) {
        throw new DiagnoseInputError(
          `${label} field "partOf" names no need ${JSON.stringify(need.partOf)}`,
        );
      }
    }
    const allowedStates = statesFor(need.role);
    const invalidState = Array.isArray(need.states)
      ? need.states.find((state) => !allowedStates.includes(state))
      : need.states;
    if (!Array.isArray(need.states) || invalidState !== undefined) {
      throw new DiagnoseInputError(
        `${label} field "states" contains ${JSON.stringify(invalidState)}; allowed values: ${allowedStates.join(', ')}`,
      );
    }
    if (need.observedAs !== undefined) {
      const problem = scopedLocatorProblem(need, needsById);
      if (problem) throw new DiagnoseInputError(`${label} ${problem}`);
      if (isScopedLocator(need.observedAs)) continue;
      if (object(need.observedAs) && typeof need.observedAs.part === 'string') {
        if (!behaviourParts.has(need.observedAs.part)) {
          throw new DiagnoseInputError(
            `${label} field "observedAs" names part ${JSON.stringify(need.observedAs.part)}, which is absent from behaviours.json parts; list the part there or fix observedAs`,
          );
        }
      } else {
        if (!object(need.observedAs) || need.observedAs.role !== need.role) {
          throw new DiagnoseInputError(
            `${label} field "observedAs.role" is ${JSON.stringify(need.observedAs?.role)}; set observedAs.role to ${JSON.stringify(need.role)}`,
          );
        }
        const pair = JSON.stringify([need.observedAs.role, need.observedAs.name]);
        if (pairs !== null && !pairs.has(pair)) {
          throw new DiagnoseInputError(
            `${label} field "observedAs" names (${need.observedAs.role}, ${JSON.stringify(need.observedAs.name)}), which is absent from behaviours.json; use a pair present in behaviours.json or fix observedAs`,
          );
        }
      }
    }
  }
  return wireframe.needs;
}

function validateMatchCoverage(needs, matches) {
  const rowsByNeed = new Map();
  for (const [index, row] of matches.entries()) {
    if (typeof row?.need !== 'string') continue;
    const rows = rowsByNeed.get(row.need) ?? [];
    rows.push(index);
    rowsByNeed.set(row.need, rows);
  }
  for (const need of needs) {
    const rows = rowsByNeed.get(need.id) ?? [];
    if (rows.length === 0) {
      throw new DiagnoseInputError(
        `diagnose step: match.json is missing match row for wireframe.json need ${JSON.stringify(need.id)}. Next: re-run Match.`,
      );
    }
    if (rows.length > 1) {
      throw new DiagnoseInputError(
        `diagnose step: match.json has duplicate match rows for wireframe.json need ${JSON.stringify(need.id)} at matches[${rows.join('], matches[')}]. Next: re-run Match.`,
      );
    }
  }
}

function fieldValue(recipe, field) {
  let value = recipe;
  for (const segment of field.split('.')) {
    if (!object(value) || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function rolePaths(rolesByState) {
  if (!object(rolesByState)) return [];
  return Object.values(rolesByState)
    .filter(object)
    .flatMap((properties) => Object.values(properties).filter((value) => typeof value === 'string'));
}

function verifyRegionIdentity(matches, recipesByEntry) {
  const partsByRegion = new Map();
  for (const row of matches) {
    if (typeof row?.parent !== 'string') continue;
    const parts = partsByRegion.get(row.parent) ?? [];
    parts.push(row);
    partsByRegion.set(row.parent, parts);
  }

  for (const region of matches.filter((row) => row?.region === true)) {
    const currentRecipe = recipesByEntry.get(region.match);
    if (!object(currentRecipe?.slotRoles)) continue;
    for (const part of partsByRegion.get(region.need) ?? []) {
      if (typeof part.slot === 'string') {
        const [slot] = part.slot.split('.');
        if (!Object.hasOwn(currentRecipe.slotRoles, slot)) {
          throw new DiagnoseInputError(
            `region ${JSON.stringify(region.need)} part ${JSON.stringify(part.need)} is missing slotRoles path ${JSON.stringify(slot)}`,
          );
        }
      }
      for (const rolePath of rolePaths(part.roles)) {
        if (fieldValue(currentRecipe.slotRoles, rolePath) === undefined) {
          throw new DiagnoseInputError(
            `region ${JSON.stringify(region.need)} part ${JSON.stringify(part.need)} is missing slotRoles path ${JSON.stringify(rolePath)}`,
          );
        }
      }
    }
  }
}

export async function diagnose({ jobFolder, catalog = catalogFiles(), templates: suppliedTemplates, design = knownComponents() }) {
  const templates = suppliedTemplates ?? await loadTemplates(path.join(repositoryRoot, 'templates'));
  const job = readJson(jobFolder, 'job.json');
  const platform = jobPlatform(job);
  // A component is built for the phone or for the desktop, so a screen is of one of them.
  if (platform === 'shared') throw new DiagnoseInputError('job.json platform is "shared", and a screen is built from the components of one platform; set mobile or desktop and run again');
  const needs = validateNeedSignatures(jobFolder, templates);
  const matches = readMatch(jobFolder);
  validateMatchCoverage(needs, matches);
  const recipesByEntry = new Map();

  for (const row of matches) {
    if (!object(row) || typeof row.match !== 'string') {
      throw new DiagnoseInputError('each match.json row must name a match');
    }
    // A component that a person named can have a card and no catalog entry.
    if (row.match === 'none' || row.match === 'none, new kind' || recipesByEntry.has(row.match)) continue;
    const found = entryMatches(catalog, row.match.split('.'));
    if (found.length !== 1 && !(found.length === 0 && design.cards.has(row.match))) {
      throw new DiagnoseInputError(`${row.match} matched ${found.length} catalog entries; fix match.json or the catalog`);
    }
    recipesByEntry.set(row.match, found[0]?.entry?.$extensions?.[appExtension]);
  }
  verifyRegionIdentity(matches, recipesByEntry);

  const result = { jobId: job.id, platform, rows: cardNeeds({ needs, matches, platform, design }) };
  writeFileSync(path.join(jobFolder, 'card-needs.json'), `${JSON.stringify(result, null, 2)}\n`);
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
