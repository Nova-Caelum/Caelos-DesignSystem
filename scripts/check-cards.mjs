#!/usr/bin/env node
// Refuses every recipe format but the recipe card (recipes/README.md). The candidate is read as data.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

import { loadCatalog, loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import {
  baseTree, createContext, guardBaseNone, object, options, readCandidateJson, readTreeJson, treeFiles,
} from './check-recipes.mjs';

const catalog = 'token_catalog';
const olderFile = `${catalog}/older-recipes.json`;
const allowancesFile = `${catalog}/card-rules.exceptions.json`;
const ruleFiles = ['recipes/README.md', 'recipes/aria-names.txt', 'recipes/css-properties.txt'];
const rules = 'The rules are in recipes/README.md.';

// The catalog fields that are status, provenance or plain values. Every other field on a catalog node
// says how a component looks or is built. A new plain field is added here, in review.
const PLAIN = new Set([
  'status', 'statusBefore', 'statusRuling', 'lifecycle', 'draftedBy', 'draftedAt', 'platform', 'productionReady',
  'gapFill', 'gaps', 'valueKind', 'part', 'property', 'owner', 'afterColor', 'shared', 'naming', 'family',
  'figma', 'figmaId', 'figmaName', 'figmaPreviousNames', 'figmaComponent', 'figmaLimit', 'figmaSpecimen',
  'inventoryName', 'formerPaths', 'displayName', 'displayNameSource', 'paletteRole', 'movedFromTier', 'tier',
  'mode', 'modes', 'modeEvidence', 'recipeInStaging', 'note', 'decision', 'decisions', 'evidence', 'provenance',
  'source', 'reference', 'review', 'reviewNotes', 'darkReview', 'loadingReview', 'candidateReview', 'open',
  'openRequirements', 'codeSyntax', 'rules', 'scope', 'organization', 'consolidation', 'glossary',
]);
const TOKEN_KEYS = new Set(['$value', '$type', '$description', '$extensions', '$schema', '$deprecated']);

// Every older-recipe field in the catalog: entry name -> field -> { file, values }.
export function olderRecipeFields(files) {
  const found = new Map();
  const add = (file, entry, field, value) => {
    if (!found.has(entry)) found.set(entry, new Map());
    const fields = found.get(entry);
    if (!fields.has(field)) fields.set(field, { file, values: [] });
    fields.get(field).values.push(value);
  };
  const walk = (file, node, entry) => {
    for (const [key, child] of Object.entries(node)) {
      if (key === '$extensions' && object(child)) {
        for (const [namespace, record] of Object.entries(child)) {
          if (namespace !== 'app.caelos' || !object(record)) add(file, entry, `$extensions.${namespace}`, record);
          else {
            for (const [field, value] of Object.entries(record)) if (!PLAIN.has(field)) add(file, entry, field, value);
          }
        }
      } else if (key.startsWith('$')) {
        if (!TOKEN_KEYS.has(key)) add(file, entry, key, child);
      } else if (object(child)) walk(file, child, entry ? `${entry}.${key}` : key);
      else add(file, entry, key, child);
    }
  };
  for (const [file, data] of files) if (object(data)) walk(file, data, '');
  return found;
}

const isTokenFile = (file) => file.endsWith('.tokens.json');

// Every file under a candidate folder. A symlink counts as a file and is never followed.
function candidateFiles(context, folder) {
  const out = [];
  const walk = (relative) => {
    let stat;
    try {
      stat = lstatSync(path.join(context.candidate, relative));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    if (!stat.isDirectory()) out.push(relative);
    else {
      for (const name of readdirSync(path.join(context.candidate, relative)).sort()) {
        if (name !== '.DS_Store') walk(`${relative}/${name}`);
      }
    }
  };
  walk(folder);
  return out;
}

function parseList(data, label) {
  const fail = () => {
    throw new Error(`${label}: expected { "entries": { "<id>": { "fields": [...], "card": "<reason>" } } }; "card" is optional`);
  };
  if (!object(data) || !object(data.entries)) fail();
  const entries = new Map();
  for (const [name, entry] of Object.entries(data.entries)) {
    const { fields, card, ...rest } = object(entry) ? entry : fail();
    if (Object.keys(rest).length || !Array.isArray(fields) || !fields.length || new Set(fields).size !== fields.length ||
        !fields.every((field) => typeof field === 'string') || (card !== undefined && !(typeof card === 'string' && card.trim()))) fail();
    entries.set(name, { fields: new Set(fields), card });
  }
  return entries;
}

function parseAllowances(data, label) {
  const text = (value) => typeof value === 'string' && value.trim();
  const valid = Array.isArray(data) && data.every((entry) => object(entry) &&
    Object.keys(entry).sort().join() === 'date,file,sha256,words' && ruleFiles.includes(entry.file) &&
    /^[0-9a-f]{64}$/.test(entry.sha256) && text(entry.words) && /^\d{4}-\d{2}-\d{2}$/.test(entry.date));
  if (!valid) {
    throw new Error(`${label}: each entry needs "file" (${ruleFiles.join(', ')}), "sha256" of the new file, ` +
      '"words" (what Daniel said) and "date" (YYYY-MM-DD)');
  }
  return data;
}

// A file that cannot be read is one more refusal, so that the rest of the report still prints.
function attempt(errors, run) {
  try {
    return run();
  } catch (error) {
    errors.push(error.message);
    return undefined;
  }
}

function checkOlderRecipes({ context, tree, atBase, requireList, cards }, errors) {
  const read = (file) => readCandidateJson(file, context);
  const actual = olderRecipeFields(candidateFiles(context, catalog).filter(isTokenFile).map((file) => [file, read(file)]));
  const before = tree && olderRecipeFields([...atBase].filter((file) => file.startsWith(`${catalog}/`) && isTokenFile(file))
    .sort().map((file) => [file, readTreeJson(file, tree, context)]));

  let listed = new Map();
  if (candidateFiles(context, olderFile).length) listed = attempt(errors, () => parseList(read(olderFile), olderFile)) ?? listed;
  else if (requireList) errors.push(`${olderFile}: the list of older recipes is missing; restore it`);
  const listedBefore = atBase.has(olderFile)
    ? parseList(readTreeJson(olderFile, tree, context), `${olderFile} at base ${tree}`) : undefined;

  for (const [name, fields] of actual) {
    for (const [field, { file, values }] of fields) {
      const at = `${file}: ${name || 'the file itself'} holds ${field}`;
      if (requireList && !listed.get(name)?.fields.has(field)) {
        errors.push(`${at}, a new older-shape recipe field. Write a recipe card instead`);
      }
      if (!before) continue;
      const old = before.get(name)?.get(field);
      if (!old) errors.push(`${at}, which is new. No older-shape recipe may be added`);
      else if (!isDeepStrictEqual(old.values, values)) errors.push(`${at}, which changed. An older recipe may only leave the catalog`);
    }
  }
  for (const [name, { fields, card }] of listed) {
    for (const field of fields) {
      if (!actual.get(name)?.has(field)) errors.push(`${olderFile}: ${name} lists ${field}, which the catalog no longer has; remove it`);
      if (listedBefore && !listedBefore.get(name)?.fields.has(field)) errors.push(`${olderFile}: ${name} ${field} was added; the list may only shrink`);
    }
    // By file as well as by card: a card that does not parse is still there.
    const hasCard = cards.has(name) || candidateFiles(context, `recipes/${name}.yaml`).length > 0;
    if (card && !(hasCard && actual.get(name)?.has('kind'))) {
      errors.push(`${olderFile}: ${name} no longer has both a card and a "kind"; remove its "card" reason`);
    }
    if (card && listedBefore && !listedBefore.get(name)?.card) {
      errors.push(`${olderFile}: ${name} gained a "card" reason; the list may only shrink`);
    }
  }
  for (const name of cards.keys()) {
    if (actual.get(name)?.has('kind') && !listed.get(name)?.card) {
      errors.push(`recipes/${name}.yaml: ${name} has both a card and an older recipe that builds a component ` +
        `("kind" in ${actual.get(name).get('kind').file}); a component exists once`);
    }
  }
  return { entries: actual.size, fields: [...actual.values()].reduce((sum, fields) => sum + fields.size, 0) };
}

function checkRuleFiles({ context, tree, atBase }, errors) {
  const present = (file) => candidateFiles(context, file).length > 0;
  if (present(allowancesFile)) parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile);
  // Only the base allows a change, so that a change and its allowance cannot arrive together.
  const allowed = atBase.has(allowancesFile)
    ? parseAllowances(readTreeJson(allowancesFile, tree, context), `${allowancesFile} at base ${tree}`) : [];
  for (const file of ruleFiles.filter((name) => atBase.has(name))) {
    const old = execFileSync('git', ['-C', context.gitRoot, 'show', `${tree}:${file}`]);
    if (!present(file) || !lstatSync(path.join(context.candidate, file)).isFile()) {
      errors.push(`${file}: the rule file is missing; restore it`);
      continue;
    }
    const current = readFileSync(path.join(context.candidate, file));
    if (current.equals(old)) continue;
    const sha256 = createHash('sha256').update(current).digest('hex');
    if (!allowed.some((entry) => entry.file === file && entry.sha256 === sha256)) {
      errors.push(`${file}: the rule file changed and the base does not allow it. Ask Daniel, then merge an entry in ` +
        `${allowancesFile} first: {"file": "${file}", "sha256": "${sha256}", "words": "...", "date": "YYYY-MM-DD"}`);
    }
  }
}

export function checkCards(values) {
  guardBaseNone(values);
  const context = createContext(values);
  const tree = values.base === 'none' ? undefined : baseTree(values.base, context);
  const atBase = tree ? treeFiles(tree, '', context) : new Set();
  const errors = [];

  // A branch from before the cards existed has no recipes folder and no list, at its base or in itself.
  const hasCards = candidateFiles(context, 'recipes').length > 0;
  const cardsExpected = hasCards || [...atBase].some((file) => file.startsWith('recipes/'));
  let cards = new Map();
  let owed = 0;
  if (cardsExpected) {
    const read = loadRecipes(path.join(context.candidate, 'recipes'), { catalog: loadCatalog(path.join(context.candidate, catalog)) });
    cards = read.cards;
    owed = read.context.owed.size;
    for (const { file, message } of read.problems) {
      errors.push(`${file === 'token_catalog' ? file : `recipes/${file}`}: ${message}`);
    }
  }

  const older = checkOlderRecipes({
    context, tree, atBase, requireList: cardsExpected || atBase.has(olderFile), cards,
  }, errors);

  for (const file of candidateFiles(context, 'openeasel')) errors.push(`${file}: openeasel/ is an older recipe format; write a recipe card`);
  if (tree) {
    for (const file of candidateFiles(context, 'templates')) {
      if (!atBase.has(file)) errors.push(`${file}: a new template is an older recipe format; write a recipe card`);
    }
  }
  attempt(errors, () => checkRuleFiles({ context, tree, atBase }, errors));
  return { errors, older, owed, cards: cards.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { errors, older, owed, cards } = checkCards(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    console.log(`Older recipes left: ${older.entries} catalog entries, ${older.fields} fields (${olderFile}).`);
    console.log(`Links that still point up a tier: ${owed} (recipes/allowed.yaml).`);
    if (errors.length) throw new Error(errors.map((error) => `${error}. ${rules}`).join('\n'));
    console.log(`Recipe cards passed: ${cards} cards.`);
  } catch (error) {
    console.error(error.message.includes(rules) ? error.message : `${error.message} ${rules}`);
    process.exitCode = 1;
  }
}
