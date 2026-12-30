#!/usr/bin/env node
// Refuses every recipe format but the recipe card (recipes/README.md). The candidate is read as data.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

import { PLATFORMS, serves } from '../atelier-engine/lib/catalog-platform.mjs';
import {
  ARIA_NAMES, CARD_LINES, CSS_NAMES, cssNames, foundation, LISTS, loadCatalog, loadRecipes, OLDER_LISTS, parseYaml, readList, SHAPES,
  WHOLE_FILE, WORD_LIST, WORDS,
} from '../atelier-engine/lib/recipe.mjs';
import {
  baseTree, createContext, guardBaseNone, object, options, readCandidateJson, readTreeJson, schemaFile, treeFiles,
} from './check-recipes.mjs';

const catalog = 'token_catalog';
const olderFile = `${catalog}/older-recipes.json`;
export const allowancesFile = `${catalog}/card-rules.exceptions.json`;
const notBuiltFile = `${catalog}/cards-not-built.json`;
const readmeFile = 'recipes/README.md';
const wordsFile = 'recipes/words.csv';
const allowedFile = 'recipes/allowed.yaml';
const scopesFile = 'recipes/scopes.yaml';
// The two rule files that still have an older file on main, and that file.
const olderRules = new Map([ARIA_NAMES, CSS_NAMES].map((name) => [`recipes/${OLDER_LISTS.get(name).file}`, name]));
const ruleFiles = [readmeFile, ...olderRules.keys(), `recipes/${ARIA_NAMES}`, `recipes/${CSS_NAMES}`, scopesFile,
  `recipes/${SHAPES}`, `recipes/${WORD_LIST}`];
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
// Plain only on a node with a $value: what gap-repair writes on a value it lands.
const VALUE_PLAIN = new Set([
  'siblings', 'dependencies', 'state', 'variant', 'condition', 'purpose', 'project', 'operation', 'base',
  'provisional', 'rationale',
]);
const TOKEN_KEYS = new Set(['$value', '$type', '$description', '$extensions', '$schema', '$deprecated']);
// Field names of older recipes that are looked for inside plain fields, beside every name the base catalog uses.
const RECIPE_NAMES = [
  'kind', 'slots', 'madeOf', 'contents', 'variants', 'defaultVariants', 'states', 'statePaints', 'layerOrder',
  'layers', 'sharedConstruction', 'shapeRadii', 'stateDecorations',
];

// Walks token files. Each field of a node goes to `recipe` or to `plain`, with the entry name of the node.
function walkCatalog(files, { recipe = () => {}, plain = () => {} }) {
  const walk = (file, node, entry) => {
    const isValue = Object.hasOwn(node, '$value');
    for (const [key, child] of Object.entries(node)) {
      if (key === '$extensions' && object(child)) {
        for (const [namespace, record] of Object.entries(child)) {
          if (namespace !== 'app.caelos' || !object(record)) recipe(file, entry, `$extensions.${namespace}`, record);
          else {
            for (const [field, value] of Object.entries(record)) {
              (PLAIN.has(field) || (isValue && VALUE_PLAIN.has(field)) ? plain : recipe)(file, entry, field, value);
            }
          }
        }
      } else if (key.startsWith('$')) (TOKEN_KEYS.has(key) ? plain : recipe)(file, entry, key, child);
      else if (object(child)) walk(file, child, entry ? `${entry}.${key}` : key);
      else recipe(file, entry, key, child);
    }
  };
  for (const [file, data] of files) if (object(data)) walk(file, data, '');
}

// Every older-recipe field in the catalog: entry name -> field -> { file, values }.
export function olderRecipeFields(files) {
  const found = new Map();
  walkCatalog(files, {
    recipe: (file, entry, field, value) => {
      if (!found.has(entry)) found.set(entry, new Map());
      const fields = found.get(entry);
      if (!fields.has(field)) fields.set(field, { file, values: [] });
      fields.get(field).values.push(value);
    },
  });
  return found;
}

// A lock file maps names such as "variants" to fingerprints. Fingerprints, or nothing, are not a recipe.
const onlyFingerprints = (value) => (value !== null && typeof value === 'object'
  ? Object.values(value).every(onlyFingerprints) : typeof value === 'string' && /^[0-9a-f]{64}$/.test(value));

// Older recipes that sit where no recipe field is expected: inside a plain field of a token file,
// or anywhere in another JSON file of the catalog. Place -> { file, value }.
function hiddenRecipes(files, names) {
  const found = new Map();
  const add = (file, place, value) => {
    if (!onlyFingerprints(value)) found.set(place, { file, value });
  };
  const search = (file, value, place, root) => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const at = `${place}${root ? ' ' : '.'}${key}`;
      if (!Array.isArray(value) && names.has(key)) add(file, at, child);
      else if (!root && key === 'app.caelos' && object(child)) {
        for (const [field, inner] of Object.entries(child)) if (!PLAIN.has(field)) add(file, `${at}.${field}`, inner);
      } else search(file, child, at);
    }
  };
  walkCatalog(files.filter(([file]) => isTokenFile(file)), {
    plain: (file, entry, field, value) => search(file, value, `${entry || 'the file itself'} ${field}`),
  });
  for (const [file, data] of files) if (!isTokenFile(file)) search(file, data, `${file}:`, true);
  return found;
}

const isTokenFile = (file) => file.endsWith('.tokens.json');
// The catalog's JSON files, without this check's own three lists and the schema, which describes older recipes and holds none.
const isCatalogJson = (file) => file.startsWith(`${catalog}/`) && /\.json$/i.test(file) &&
  ![olderFile, allowancesFile, notBuiltFile, schemaFile].includes(file);

// Every file under a candidate folder. A symlink counts as a file and is never followed.
export function candidateFiles(context, folder) {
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

const filled = (value) => typeof value === 'string' && value.trim();

export function parseAllowances(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => {
    if (!object(entry) || !filled(entry.words) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return false;
    const keys = Object.keys(entry).sort().join();
    if (keys === 'date,word,words') return Boolean(filled(entry.word));
    if (keys === 'component,date,words') return Boolean(filled(entry.component));
    return keys === 'date,file,sha256,words' && ruleFiles.includes(entry.file) && /^[0-9a-f]{64}$/.test(entry.sha256);
  });
  if (!valid) {
    throw new Error(`${label}: each entry needs "words" (what Daniel said), "date" (YYYY-MM-DD) and one of: "word" ` +
      `(a word of our own), "component" (the id of a new component), or "file" (${ruleFiles.join(', ')}) with "sha256" of the new file`);
  }
  return data;
}

// The cards that are not built for a platform yet: "<card> on <platform>" -> the entry.
export function parseNotBuilt(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => object(entry) &&
    Object.keys(entry).sort().join() === 'card,platform,reason' && filled(entry.card) && filled(entry.reason) &&
    ['desktop', 'mobile'].includes(entry.platform));
  const entries = new Map(valid ? data.map((entry) => [`${entry.card} on ${entry.platform}`, entry]) : []);
  if (!valid || entries.size !== data.length) {
    throw new Error(`${label}: expected a list of { "card", "platform", "reason" }, with platform desktop or mobile, ` +
      'and each card once for a platform');
  }
  return entries;
}

// The build may leave out a card only when this list names it. With no list at the base, this is the first one.
function checkNotBuilt({ context, tree, atBase, cards }, errors) {
  if (!candidateFiles(context, notBuiltFile).length) return;
  const listed = parseNotBuilt(readCandidateJson(notBuiltFile, context), notBuiltFile);
  const before = atBase.has(notBuiltFile)
    ? parseNotBuilt(readTreeJson(notBuiltFile, tree, context), `${notBuiltFile} at base ${tree}`) : undefined;
  for (const [name, { card, platform }] of listed) {
    // A card with a wrong platform line has its own message; its place on this list is not the mistake.
    if (cards.has(card) && !PLATFORMS.includes(cards.get(card).platform)) continue;
    if (!cards.has(card) || !serves(cards.get(card).platform, platform)) {
      errors.push(`${notBuiltFile}: there is no card ${card} for ${platform}; remove it`);
    }
    if (before && !before.has(name)) errors.push(`${notBuiltFile}: ${name} was added; the list may only shrink`);
  }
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
  const files = candidateFiles(context, catalog).filter(isCatalogJson).map((file) => [file, read(file)]);
  const actual = olderRecipeFields(files.filter(([file]) => isTokenFile(file)));
  const filesBefore = tree && [...atBase].filter(isCatalogJson).sort()
    .map((file) => [file, readTreeJson(file, tree, context)]);
  const before = tree && olderRecipeFields(filesBefore.filter(([file]) => isTokenFile(file)));
  if (tree) {
    const names = new Set([...RECIPE_NAMES, ...[...before.values()].flatMap((fields) => [...fields.keys()])]);
    const old = hiddenRecipes(filesBefore, names);
    for (const [place, { file, value }] of hiddenRecipes(files, names)) {
      if (!old.has(place) || !isDeepStrictEqual(old.get(place).value, value)) {
        errors.push(`${file}: ${place.replace(`${file}: `, '')} is an older-shape recipe inside a field or file ` +
          'that holds plain data, and it is new or changed. Write a recipe card instead');
      }
    }
  }

  let listed = new Map();
  if (candidateFiles(context, olderFile).length) listed = attempt(errors, () => parseList(read(olderFile), olderFile)) ?? listed;
  else if (requireList) errors.push(`${olderFile}: the list of older recipes is missing; restore it`);
  const listedBefore = atBase.has(olderFile)
    ? parseList(readTreeJson(olderFile, tree, context), `${olderFile} at base ${tree}`) : undefined;

  for (const [name, fields] of actual) {
    const entry = name || 'the file itself';
    const added = new Map();
    for (const [field, { file, values }] of fields) {
      const old = before?.get(name)?.get(field);
      if ((before && !old) || (requireList && !listed.get(name)?.fields.has(field))) {
        added.set(file, [...(added.get(file) ?? []), field]);
      } else if (old && !isDeepStrictEqual(old.values, values)) {
        errors.push(`${file}: ${entry} holds ${field}, which changed. An older recipe may only leave ` +
          'the catalog. Put it back as it was, and write the change on a recipe card');
      }
    }
    for (const [file, names] of added) {
      errors.push(`${file}: ${entry} holds ${names.join(', ')}: new fields of an older recipe format. ` +
        `Take them out. A component is written as one card, recipes/${name || '<id>'}.yaml`);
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
      // A card under a wrong file name has no file here, so no line. A symlink is not read.
      const card = path.join(context.candidate, `recipes/${name}.yaml`);
      const line = lstatSync(card, { throwIfNoEntry: false })?.isFile()
        ? `:${parseYaml(readFileSync(card, 'utf8')).lineAt(['id'])}` : '';
      errors.push(`recipes/${name}.yaml${line}: ${name} has both a card and an older recipe that builds a component ` +
        `("kind" in ${actual.get(name).get('kind').file}); a component exists once`);
    }
  }
  return { entries: actual.size, fields: [...actual.values()].reduce((sum, fields) => sum + fields.size, 0) };
}

// What a rule file says. The review mark in the README is Daniel's to write at any time.
const ruleText = (file, bytes) => {
  const text = bytes.toString('latin1');
  return file === readmeFile ? text.replace(/^\*\*Daniel reviewed:\*\*.*$/m, '') : text;
};

// The words that no published format has: their status starts with "ours".
const ownWords = (words) => new Set(Object.entries(words?.data?.words ?? {})
  .filter(([, about]) => /^\s*ours/i.test(about?.status)).map(([word]) => word));
// The line of a word. In the older file a word is the first cell of its line.
const wordLine = ({ parsed, text }, word) => (parsed ? parsed.lineAt(['words', word])
  : text.split('\n').findIndex((line, at) => at > 0 && line.split(',')[0].replaceAll('"', '') === word) + 1);

// The lines that `others` does not have. The same line twice counts twice.
export function missing(lines, others) {
  const left = [...others];
  return lines.filter((line) => {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

// The lists of allowed.yaml that may only shrink, as one line for each entry. `lineAt` gives the line of an entry.
const allowances = (text) => {
  const { data, lineAt } = parseYaml(text);
  const entries = (name, line) => (Array.isArray(data?.[name]) ? data[name].map(line) : undefined);
  return {
    owed: entries('owed', (entry) => `${entry?.card} -> ${entry?.link}`),
    scopes: entries('scopes', (entry) => `${entry?.card} ${entry?.property} -> ${entry?.link}`),
    'written-by-hand': entries('written-by-hand', (entry) => `${entry?.card} ${entry?.line}`),
    lineAt,
  };
};

// What may only change with the base's permission, or only shrink against it.
function checkAgainstBase({ context, tree, atBase }, errors) {
  const present = (file) => candidateFiles(context, file).length > 0;
  const isFile = (file) => present(file) && lstatSync(path.join(context.candidate, file)).isFile();
  const current = (file) => readFileSync(path.join(context.candidate, file));
  const old = (file) => execFileSync('git', ['-C', context.gitRoot, 'show', `${tree}:${file}`]);
  if (present(allowancesFile)) parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile);
  // Only the base allows a change, so that a change and its allowance cannot arrive together.
  const allowed = atBase.has(allowancesFile)
    ? parseAllowances(readTreeJson(allowancesFile, tree, context), `${allowancesFile} at base ${tree}`) : [];
  const ask = `Ask Daniel, then merge an entry in ${allowancesFile} first:`;

  // A list from the folder of the base or of the candidate.
  const listAtBase = (name) => readList(name, (file) => (atBase.has(`recipes/${file}`) ? old(`recipes/${file}`).toString('utf8') : undefined));
  const listNow = (name) => readList(name, (file) => (isFile(`recipes/${file}`) ? current(`recipes/${file}`).toString('utf8') : undefined));

  for (const file of ruleFiles.filter((name) => atBase.has(name))) {
    // A list becomes YAML with the same entries in the same order. That is no change of a rule.
    const name = olderRules.get(file);
    if (name && !present(file) && isFile(`recipes/${name}`)) {
      if (!isDeepStrictEqual(listNow(name).data, listAtBase(name).data)) {
        errors.push(`recipes/${name}:${WHOLE_FILE.line}: the entries are not the same as in ${file}, which it replaces. Write the same entries in the same order (${WHOLE_FILE.near})`);
      }
      continue;
    }
    if (!isFile(file)) {
      errors.push(`${file}: the rule file is missing; restore it`);
      continue;
    }
    const text = ruleText(file, current(file));
    if (text === ruleText(file, old(file))) continue;
    const sha256 = createHash('sha256').update(text, 'latin1').digest('hex');
    if (!allowed.some((entry) => entry.file === file && entry.sha256 === sha256)) {
      // The fingerprint is of the whole file, so no one line is the change.
      errors.push(`${file}:${WHOLE_FILE.line}: the rule file changed and the base does not allow it. ${ask} ` +
        `{"file": "${file}", "sha256": "${sha256}", "words": "...", "date": "YYYY-MM-DD"} (${WHOLE_FILE.near})`);
    }
  }

  const wordsAtBase = listAtBase(WORDS);
  const wordsNow = listNow(WORDS);
  if (wordsAtBase && wordsNow) {
    const before = ownWords(wordsAtBase);
    for (const word of ownWords(wordsNow)) {
      if (!before.has(word) && !allowed.some((entry) => entry.word === word)) {
        errors.push(`recipes/${wordsNow.file}:${wordLine(wordsNow, word)}: "${word}" is a word of our own, which needs Daniel's yes. ${ask} ` +
          `{"word": "${word}", "words": "...", "date": "YYYY-MM-DD"}`);
      }
    }
  }

  if (atBase.has(allowedFile) && isFile(allowedFile)) {
    const { lineAt: _, ...before } = allowances(old(allowedFile).toString('utf8'));
    const { lineAt, ...now } = allowances(current(allowedFile).toString('utf8'));
    for (const [list, entries] of Object.entries(now)) {
      // A list arrives once. From then on it stays, so that it cannot come back longer.
      if (!before[list]) continue;
      if (!entries) errors.push(`${allowedFile}:${WHOLE_FILE.line}: the list "${list}" is missing; restore it, empty when nothing is on it (${WHOLE_FILE.near})`);
      // The same entry twice has two lines: each one that is added takes the last line that is still free.
      let free = [...(entries ?? []).entries()];
      for (const entry of missing(entries ?? [], before[list]).reverse()) {
        const [index] = free.findLast(([, text]) => text === entry);
        free = free.filter(([at]) => at !== index);
        errors.push(`${allowedFile}:${lineAt([list, index])}: ${entry} was added to "${list}"; the list may only shrink`);
      }
    }
  }
}

// The names nearest to a wrong one, so that a slip is quick to correct. Nothing when no name is near.
function nearest(wrong, names) {
  const distance = (a, b) => {
    let row = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i];
      for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
      row = next;
    }
    return row[b.length];
  };
  const all = [...new Set(names)].map((name) => [distance(wrong, name), name]).sort(([a], [b]) => a - b);
  const limit = Math.min(Math.max(2, Math.floor(wrong.length / 5)), (all[0]?.[0] ?? 0) + 1);
  const near = all.filter(([far]) => far <= limit).slice(0, 3).map(([, name]) => name);
  return near.length ? `. Did you mean ${near.join(' or ')}?` : '.';
}

// The value with the nearest number in the groups that a place takes. Nothing when no number is within a quarter of it.
function nearNumber(link, groups, { values }) {
  const number = (name) => {
    const { t, v } = values.get(name);
    return t === 'dimension' ? { size: v.value, unit: v.unit } : { size: v, unit: t };
  };
  const base = foundation(link, values);
  const wrong = number(base ?? link);
  if (typeof wrong.size !== 'number') return '';
  const [near] = groups.flatMap((group) => [...values.keys()].filter((name) => name.startsWith(`${group}.`)))
    .map((name) => ({ name, ...number(name) }))
    .filter(({ size, unit }) => unit === wrong.unit && Math.abs(size - wrong.size) <= Math.abs(wrong.size) / 4)
    .sort((a, b) => Math.abs(a.size - wrong.size) - Math.abs(b.size - wrong.size));
  if (!near) return '';
  return near.size === wrong.size ? ` ${near.name} has the same number.` : ` The nearest number is ${near.name}.`;
}

// `undecided` is for motion only: the `motion` line of the defaults, and the CSS fields of a transition or an animation.
// This is a rule of the gate, not of the reader: the engine reads its drafts with that word in them.
// The files are read as they are typed, so the word that the reader puts for a wrong shape block is not seen.
function undecidedLines(folder) {
  const out = [];
  // A missing list has its refusal from the reader. With no list, no field is a CSS field.
  const css = cssNames(folder);
  const skipped = LISTS.filter((name) => name !== 'defaults.yaml');
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.yaml') && !skipped.includes(name)).sort()) {
    if (!lstatSync(path.join(folder, file)).isFile()) continue;
    const { data, problems, lineAt } = parseYaml(readFileSync(path.join(folder, file), 'utf8'));
    if (problems.length) continue;
    const walk = (value, key, steps) => {
      if (typeof value === 'string') {
        const motion = (css.has(key) && /^(transition|animation)/.test(key)) || (file === 'defaults.yaml' && steps.join() === 'motion');
        // The reader has its own refusal for the platform line.
        if (value.trim() === 'undecided' && !motion && steps.join() !== 'platform') {
          const where = steps.filter((step) => typeof step === 'string').join(' > ');
          out.push(`recipes/${file}:${lineAt(steps)}: ${where}: undecided is for motion only. Ask Daniel for the value`);
        }
      } else if (Array.isArray(value)) value.forEach((item, index) => walk(item, key, [...steps, index]));
      // A slot of a shape block has its refusal from the reader.
      else if (value && typeof value === 'object' && !(css.has(key) && Object.hasOwn(value, 'shape'))) {
        for (const [name, item] of Object.entries(value)) walk(item, name, [...steps, name]);
      }
    };
    walk(data, null, []);
  }
  return out;
}

// What to do about a message of the reader. The reader says where and what is wrong; the first line that fits says the next step.
const STEPS = [
  [/([^\s:]+):? (?:is )?not a word in our list$/, ([, word], { context }) => `${nearest(word, [...CARD_LINES, ...context.words])} ` +
    `The lines of a card are in recipes/README.md; the words for its parts, slots and props are in ${wordsFile}. Use one of those. A new word needs Daniel's yes`],
  [/([^\s:]+) is not a CSS name$/, ([, word], { context }) => `${nearest(word, context.css)} Use a property from recipes/css-properties.txt`],
  [/no value named (\S+)$/, ([, name], { catalog: { values } }) => `${nearest(name, values.keys())} Link a value that ${catalog}/ has. ` +
    'If none is right, do not make one up: name the missing value to Daniel'],
  [/no recipe named (\S+)$/, ([, name], { context }) => `${nearest(name, [...context.recipeIds, ...context.styles])} ` +
    'A card is a file in recipes/, and a look is a line in recipes/layerStyles.yaml or a shared piece'],
  [/glyph (\S+) is not in the catalog$/, ([, name], { context }) => `${nearest(name, context.glyphs)} The glyphs are in assets/icons/manifest.json`],
  [/: contains (\S+), which is not a part$/, () => '. Each name under contains needs its own part under anatomy. Correct the name, or add the part'],
  [/part \S+: in no other part$/, () => '. Every part but root is named under contains of exactly one part'],
  [/is not a W3C (?:role|ARIA name)$/, () => '. Use a name from recipes/aria-names.txt'],
  [/^this file of the format is missing$/, () => '. Restore it. When you did not take it away, the branch is old: bring the branch up to date with main'],
  [/: missing$/, () => '. Every card has all of its lines. Copy the shape of a card that passes, such as recipes/controls.shared.button.yaml'],
  [/ is empty$/, () => '. Write a value or none'],
  [/states [^:]+: \S+ is missing$/, () => '. A card names a look for every state that it has. Name one from recipes/layerStyles.yaml'],
  [/is not a state of this card$/, () => '. The states are default, hover, focus and pressed, and one for each on and off prop, such as disabled'],
  [/links up a tier, to .*$/, () => '. A card links only to its own tier or a lower one. Link the lower value that it is made of'],
  [/is new, and is not in pieces\.csv$/, () => '. A line on a shared look changes every card that uses it. Add it to recipes/pieces.csv, or put it on the card'],
  [/the line ".*" is gone$/, () => '. Put it back, or take its line out of recipes/pieces.csv'],
  [/(\S+) (?:is (?:\S+, )?made for|has a value of its own and no foundation,) .* takes (.*)$/, ([, link, takes], { catalog: { values } }) =>
    `.${nearNumber(link, [...takes.matchAll(/\((base\.[\w.-]+)\)/g)].map(([, group]) => group), { values })} ` +
    'Link the value that is made for this place. If none is right, do not bend another one: name the missing value to Daniel'],
  [/\{.* is not a link$/, () => '. Write a link as {name}, with no space in it'],
  [/ is a group of values, and .* takes .*$/, () => '. Link one value of a group'],
  [/ does not take \S+\(\)\. It takes .*$/, () => '. Write one of those'],
  [/ in the catalog, and \S+, which it stands for, is a \S+$/, () => `. Give both the same $type in ${catalog}/`],
  [/ does not say which values (.*) takes$/, ([, place]) => `. Check that ${place} is the right property. When it is, it needs a line in ${scopesFile}, ` +
    "and that needs Daniel's yes"],
  [/: the catalog value .* is not used$/, () => `. Use it on a card, or name it in ${allowedFile} with the reason`],
];
export const nextStep = (message, read) => {
  for (const [pattern, step] of STEPS) {
    const match = pattern.exec(message);
    if (match) return step(match, read);
  }
  return '';
};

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
  let outside = 0;
  let byHand = 0;
  if (cardsExpected) {
    const read = loadRecipes(path.join(context.candidate, 'recipes'), { catalog: loadCatalog(path.join(context.candidate, catalog)) });
    cards = read.cards;
    owed = read.context.owed.size;
    outside = read.context.outside.size;
    byHand = [...read.context.byHand.values()].flat().length;
    for (const { file, message, line, near } of read.problems) {
      const where = file === 'token_catalog' ? file : `recipes/${file}${line ? `:${line}` : ''}`;
      errors.push(`${where}: ${message}${nextStep(message, read)}${near ? ` (${near})` : ''}`);
    }
    errors.push(...undecidedLines(path.join(context.candidate, 'recipes')));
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
  attempt(errors, () => checkAgainstBase({ context, tree, atBase }, errors));
  attempt(errors, () => checkNotBuilt({ context, tree, atBase, cards }, errors));
  return { errors, older, owed, outside, byHand, cards: cards.size };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { errors, older, owed, outside, byHand, cards } = checkCards(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    console.log(`Older recipes left: ${older.entries} catalog entries, ${older.fields} fields (${olderFile}).`);
    console.log(`Links that still point up a tier: ${owed} (${allowedFile}).`);
    console.log(`Values in a place that they are not made for: ${outside} (${allowedFile}).`);
    console.log(`Values that are written by hand: ${byHand} (${allowedFile}).`);
    if (errors.length) throw new Error([...errors.map((error) => `${error}.`), rules].join('\n'));
    console.log(`Recipe cards passed: ${cards} cards.`);
  } catch (error) {
    console.error(error.message.includes(rules) ? error.message : `${error.message} ${rules}`);
    process.exitCode = 1;
  }
}
