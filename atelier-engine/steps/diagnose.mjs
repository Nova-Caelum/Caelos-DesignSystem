import {
  existsSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadTemplates } from '../../scripts/generate-components.mjs';
import {
  isWidget, partsVocabulary, roleCoverage, roles, statesFor,
} from '../lib/kind-vocabulary.mjs';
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
  const needIds = new Set();
  for (const [index, need] of wireframe.needs.entries()) {
    const id = need?.id;
    if (typeof id === 'string' && needIds.has(id)) {
      throw new DiagnoseInputError(
        `diagnose step: wireframe.json has duplicate need id ${JSON.stringify(id)} at needs[${index}]. Next: re-run Craft.`,
      );
    }
    needIds.add(id);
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
      if (!needIds.has(need.partOf)) {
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
  return { needs: wireframe.needs, behaviourPairs: pairs ?? new Set() };
}

function validateMatchCoverage(needs, matches) {
  // Empty matches are used while diagnose is producing kind matches before Match runs.
  // Once Match has emitted any row, it must account for every Craft need exactly once.
  if (matches.length === 0) return;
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

function effectiveNeeds(needs) {
  const partsByNeed = new Map(needs.map((need) => [
    need.id,
    new Set([...(need.parts ?? []), ...(need.newParts ?? [])]),
  ]));
  let changed;
  do {
    changed = false;
    for (const need of needs) {
      if (typeof need.partOf !== 'string') continue;
      const ownerParts = partsByNeed.get(need.partOf);
      for (const part of partsByNeed.get(need.id)) {
        if (!ownerParts.has(part)) {
          ownerParts.add(part);
          changed = true;
        }
      }
    }
  } while (changed);
  return needs.map((need) => ({
    ...need,
    parts: [...partsByNeed.get(need.id)].sort(compareCodeUnits),
  }));
}

function missingValues(requested, available) {
  const allowed = new Set(available);
  return requested.filter((value) => !allowed.has(value));
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function kindMatch(need, templates, roleStatus) {
  const partOfIgnored = typeof need.partOf === 'string' && isWidget(need.role);
  if (typeof need.partOf === 'string' && !partOfIgnored) {
    return {
      need: need.id,
      role: need.role,
      parts: need.parts,
      outcome: 'part-of-need',
      partOf: need.partOf,
      candidates: [],
      roleStatus,
    };
  }
  if (need.markup === true) {
    return {
      need: need.id,
      role: need.role,
      parts: need.parts,
      outcome: 'markup',
      candidates: [],
      roleStatus,
    };
  }
  let candidates = [...templates]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([kind, template]) => {
      const { contract } = template;
      if (need.role !== contract.role) return { kind, failedGate: 'role' };

      const missingStates = missingValues(need.states, contract.states);
      const unsupportedParts = contract.layers === 'record'
        ? []
        : missingValues(need.parts, contract.parts);
      const missingParts = contract.contentSlot ? [] : unsupportedParts;
      if (missingStates.length > 0) {
        return {
          kind, failedGate: 'states', missingStates, missingParts,
        };
      }
      if (missingParts.length > 0) {
        return {
          kind, failedGate: 'parts', missingStates, missingParts,
        };
      }
      return { kind };
    });
  const passing = candidates.filter(({ failedGate }) => failedGate === undefined);
  let outcome;
  let kind;
  if (passing.length === 1) {
    outcome = 'reuse';
    kind = passing[0].kind;
  } else if (passing.length > 1) {
    outcome = 'confirm-tie';
  } else if (candidates.every(({ failedGate }) => failedGate === 'role')) {
    const owners = [...templates]
      .filter(([, template]) => template.contract.innerRoles?.includes(need.role))
      .map(([owner]) => owner)
      .sort(compareCodeUnits);
    if (owners.length > 0) {
      const ownerSet = new Set(owners);
      candidates = candidates.map((candidate) => ownerSet.has(candidate.kind)
        ? { kind: candidate.kind, partOf: true }
        : candidate);
      if (owners.length === 1) {
        outcome = 'part-of';
        [kind] = owners;
      } else {
        outcome = 'confirm-tie';
      }
    } else {
      outcome = roleStatus === 'abstract' || roleStatus === 'deferred' ? 'refused' : 'new';
    }
  } else if (candidates.some(({ failedGate }) => failedGate !== 'role')) {
    outcome = 'extend';
  } else {
    outcome = roleStatus === 'abstract' || roleStatus === 'deferred' ? 'refused' : 'new';
  }
  const selectedContract = kind === undefined ? undefined : templates.get(kind)?.contract;
  const asContent = outcome === 'reuse' && selectedContract?.contentSlot
    ? missingValues(need.parts, selectedContract.parts)
    : [];
  return {
    need: need.id,
    role: need.role,
    parts: need.parts,
    outcome,
    ...(kind === undefined ? {} : { kind }),
    ...(asContent.length === 0 ? {} : { asContent }),
    ...(partOfIgnored ? {
      partOfIgnored: need.partOf,
      partOfIgnoredReason: 'widget roles are components even when nested',
    } : {}),
    candidates,
    roleStatus,
  };
}

function kindMatches(rawNeeds, templates, catalog, behaviourPairs) {
  const needs = effectiveNeeds(rawNeeds);
  const coverageCatalog = Array.isArray(catalog?.entries) ? catalog : { entries: [] };
  const statuses = new Map(
    roleCoverage({ templates, catalog: coverageCatalog }).map(({ role, status }) => [role, status]),
  );
  const matchedNeeds = needs.map((need) => kindMatch(need, templates, statuses.get(need.role)));
  const counts = {
    reuse: 0,
    extend: 0,
    new: 0,
    partOf: 0,
    partOfNeed: 0,
    markup: 0,
    tie: 0,
    refused: 0,
  };
  for (const match of matchedNeeds) {
    const count = match.outcome === 'confirm-tie' ? 'tie'
      : match.outcome === 'part-of' ? 'partOf'
        : match.outcome === 'part-of-need' ? 'partOfNeed'
        : match.outcome;
    counts[count] += 1;
  }
  const claimed = new Set(needs
    .filter((need) => object(need.observedAs)
      && typeof need.observedAs.role === 'string'
      && typeof need.observedAs.name === 'string')
    .map((need) => JSON.stringify([need.observedAs.role, need.observedAs.name])));
  const unclaimedBehaviour = [...behaviourPairs]
    .filter((pair) => !claimed.has(pair))
    .map((pair) => {
      const [role, name] = JSON.parse(pair);
      return { role, name };
    });
  return { needs: matchedNeeds, counts, unclaimedBehaviour };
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

function rolePaths(rolesByState) {
  if (!object(rolesByState)) return [];
  return Object.values(rolesByState)
    .filter(object)
    .flatMap((properties) => Object.values(properties).filter((value) => typeof value === 'string'));
}

function verifyRegionIdentity(matches, recipesByEntry) {
  const unverified = new Set();
  const partsByRegion = new Map();
  for (const row of matches) {
    if (typeof row?.parent !== 'string') continue;
    const parts = partsByRegion.get(row.parent) ?? [];
    parts.push(row);
    partsByRegion.set(row.parent, parts);
  }

  for (const region of matches.filter((row) => row?.region === true)) {
    const currentRecipe = recipesByEntry.get(region.match);
    if (currentRecipe === undefined) continue;
    if (!object(currentRecipe.slotRoles)) {
      unverified.add(region.match);
      continue;
    }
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
  return unverified;
}

export async function diagnose({ jobFolder, catalog = catalogFiles(), templates: suppliedTemplates }) {
  const templates = suppliedTemplates ?? await loadTemplates(path.join(repositoryRoot, 'templates'));
  const { needs, behaviourPairs } = validateNeedSignatures(jobFolder, templates);
  const matches = readMatch(jobFolder);
  validateMatchCoverage(needs, matches);
  const entries = [];
  const seen = new Set();
  const recipesByEntry = new Map();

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
    recipesByEntry.set(row.match, currentRecipe);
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

  const unverifiedIdentity = verifyRegionIdentity(matches, recipesByEntry);
  for (const entry of entries) {
    if (unverifiedIdentity.has(entry.entry)) entry.identity = 'unverified';
  }

  const result = {
    entries,
    templates: Object.fromEntries(
      [...templates].map(([kind, template]) => [kind, [...template.requiredFields]]),
    ),
  };
  writeFileSync(
    path.join(jobFolder, 'kind-matches.json'),
    `${JSON.stringify(kindMatches(needs, templates, catalog, behaviourPairs), null, 2)}\n`,
  );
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
