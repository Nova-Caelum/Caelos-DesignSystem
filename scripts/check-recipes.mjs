import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const directory = 'token_catalog';
const extension = 'app.caelos';
const tierFile = /^0[0-5]-[\w.-]+\.tokens\.json$/;
export const exceptionsFile = `${directory}/tier-line.exceptions.json`;
export const schemaFile = `${directory}/recipe.schema.json`;
export const paintFile = `${directory}/paint-families.json`;
export const trustedRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const maxBuffer = 16 * 1024 * 1024;
const annotationKeys = new Set(['title', 'description', '$comment']);
const topSchemaKeys = new Set([
  '$schema', 'title', 'description', '$comment', 'type', 'required', 'properties', 'additionalProperties',
]);
const propertySchemaKeys = new Set([
  'type', 'enum', 'minLength', 'pattern', 'format', 'minProperties', 'minItems', 'maxItems', 'uniqueItems',
  'items', 'const', 'required', 'additionalProperties',
]);
const tightenOnlyKeywords = [
  'enum', 'minItems', 'maxItems', 'pattern', 'minLength', 'const', 'required', 'additionalProperties',
];

export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isRecipeRecord(tier, segments) {
  return tier > 0 && segments.length === 3;
}

// The entries that a recipe card builds. `kind` names the template of an older recipe, so they need none.
// That a card is right is the job of check:cards. A candidate from before the cards has no recipes folder.
export async function entriesWithCard(candidate) {
  const folder = path.join(candidate, 'recipes');
  if (!existsSync(folder)) return new Set();
  const { loadRecipes } = await import('../atelier-engine/lib/recipe.mjs');
  return new Set(loadRecipes(folder).cards.keys());
}

function optionName(flag) {
  return flag.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

export function options(args, allowed) {
  const values = {
    base: 'origin/main',
    candidate: process.cwd(),
    gitRoot: process.env.CAELOS_CATALOG_GIT_ROOT || process.cwd(),
  };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!allowed.includes(flag) || seen.has(flag) || !value || value.startsWith('--')) {
      throw new Error(`invalid argument ${flag}; use ${allowed.map((name) => `${name} <value>`).join(', ')}`);
    }
    seen.add(flag);
    values[optionName(flag)] = value;
  }
  values.candidate = path.resolve(values.candidate);
  values.gitRoot = path.resolve(values.gitRoot);
  values.provided = seen;
  return values;
}

export function createContext(values) {
  return { candidate: path.resolve(values.candidate), gitRoot: path.resolve(values.gitRoot) };
}

function git(context, args) {
  return execFileSync('git', ['-C', context.gitRoot, ...args], {
    encoding: 'utf8', maxBuffer, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function baseTree(ref, context) {
  try {
    return git(context, ['rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`]).trim();
  } catch {
    throw new Error(`cannot read Git base ${ref}; fetch the base branch or pass --base <ref>`);
  }
}

export function treeFiles(tree, prefix, context) {
  const args = ['ls-tree', '-r', '--name-only', '-z', tree, '--'];
  if (prefix) args.push(prefix);
  return new Set(git(context, args).split('\0').filter(Boolean));
}

export function readTreeJson(file, tree, context) {
  const source = `${file} at base ${tree}`;
  try {
    return JSON.parse(git(context, ['show', `${tree}:${file}`]));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'invalid JSON' : 'cannot read input';
    throw new Error(`${source}: ${reason}; supply a readable JSON file`);
  }
}

function relativeInside(root, file, label) {
  const absolute = path.resolve(root, file);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label}: path must stay inside the candidate; pass a candidate-relative file`);
  }
  return { absolute, relative };
}

function regularCandidatePath(context, file) {
  const { absolute, relative } = relativeInside(context.candidate, file, file);
  const parts = relative.split(path.sep);
  let current = context.candidate;
  for (const part of ['', ...parts]) {
    if (part) current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return { absolute, relative };
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`${relative}: candidate input is a symlink; replace the symlink with a regular file`);
    }
  }
  return { absolute, relative };
}

export function readCandidateJson(file, context) {
  const { absolute, relative } = regularCandidatePath(context, file);
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'invalid JSON' : 'cannot read input';
    throw new Error(`${relative}: ${reason}; supply a readable JSON file`);
  }
}

function readTrustedJson(file) {
  const absolute = path.join(trustedRoot, file);
  try {
    return JSON.parse(readFileSync(absolute, 'utf8'));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'invalid JSON' : 'cannot read input';
    throw new Error(`${file}: ${reason}; restore the trusted checker input`);
  }
}

function stringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim());
}

export function exceptionNames(data, label) {
  if (!stringList(data) || new Set(data).size !== data.length) {
    throw new Error(`${label}: expected an array of distinct token names; fix the exception list`);
  }
  return new Set(data);
}

function unsupportedSchema(label, property, keyword) {
  throw new Error(`${label}: keyword ${keyword} on property ${property} is not supported; the checker does not implement it`);
}

function validatePropertySchema(rule, label, property) {
  if (!object(rule)) throw new Error(`${label}: property ${property} must be a schema object; fix the recipe schema`);
  for (const keyword of Object.keys(rule)) {
    if (annotationKeys.has(keyword) || keyword.startsWith('x-caelos-')) continue;
    if (!propertySchemaKeys.has(keyword)) unsupportedSchema(label, property, keyword);
  }
  if (!['string', 'object', 'array'].includes(rule.type) || typeof rule.type !== 'string') {
    unsupportedSchema(label, property, 'type');
  }
  if (rule.format !== undefined && rule.format !== 'date-time') unsupportedSchema(label, property, 'format');
  if (rule.enum !== undefined && !Array.isArray(rule.enum)) unsupportedSchema(label, property, 'enum');
  for (const keyword of ['minLength', 'minItems', 'maxItems']) {
    if (rule[keyword] !== undefined && (!Number.isInteger(rule[keyword]) || rule[keyword] < 0)) {
      unsupportedSchema(label, property, keyword);
    }
  }
  if (rule.pattern !== undefined) {
    if (typeof rule.pattern !== 'string') unsupportedSchema(label, property, 'pattern');
    try {
      new RegExp(rule.pattern);
    } catch {
      unsupportedSchema(label, property, 'pattern');
    }
  }
  if (rule.required !== undefined && (!stringList(rule.required) || new Set(rule.required).size !== rule.required.length)) {
    unsupportedSchema(label, property, 'required');
  }
  if (rule.additionalProperties !== undefined && typeof rule.additionalProperties !== 'boolean') {
    unsupportedSchema(label, property, 'additionalProperties');
  }
  if (rule.items !== undefined) validatePropertySchema(rule.items, label, `${property}.items`);
}

export function validateSchema(schema, label) {
  if (!object(schema)) throw new Error(`${label}: expected a schema object; fix the recipe schema`);
  for (const keyword of Object.keys(schema)) {
    if (!topSchemaKeys.has(keyword)) unsupportedSchema(label, '<schema>', keyword);
  }
  if (schema.type !== 'object') unsupportedSchema(label, '<schema>', 'type');
  if (!object(schema.properties) || !stringList(schema.required) ||
      schema.required.some((name) => !Object.hasOwn(schema.properties, name))) {
    throw new Error(`${label}: expected record properties and required field names; fix the recipe schema`);
  }
  if (new Set(schema.required).size !== schema.required.length) unsupportedSchema(label, '<schema>', 'required');
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    unsupportedSchema(label, '<schema>', 'additionalProperties');
  }
  for (const [property, rule] of Object.entries(schema.properties)) validatePropertySchema(rule, label, property);
  return schema;
}

function includesDeep(list, value) {
  return list.some((item) => isDeepStrictEqual(item, value));
}

function loosenedSchema(pathName, keyword, detail = '') {
  const kind = keyword.startsWith('x-caelos-') ? 'marker' : 'keyword';
  throw new Error(
    `${schemaFile}: property path ${pathName}: ${kind} ${keyword} was loosened${detail}; restore or tighten it`,
  );
}

function compareTightenOnlyRule(previous, candidate, pathName) {
  const prior = object(previous) ? previous : {};
  const next = object(candidate) ? candidate : {};
  const markers = new Set([...Object.keys(prior), ...Object.keys(next)]
    .filter((key) => key.startsWith('x-caelos-')));
  for (const marker of markers) {
    const before = prior[marker];
    const after = next[marker];
    const booleanMarker = marker === 'x-caelos-ignore-for-change' || marker === 'x-caelos-required-on-active-recipe';
    if (booleanMarker && after !== undefined && typeof after !== 'boolean') {
      loosenedSchema(pathName, marker, '; a marker must be true or false');
    }
    if (marker === 'x-caelos-ignore-for-change') {
      if (before !== true && after === true) loosenedSchema(pathName, marker);
    } else if (marker === 'x-caelos-required-from-tier') {
      if (before !== undefined && !(Number.isInteger(after) && after <= before)) loosenedSchema(pathName, marker);
    } else if (marker === 'x-caelos-required-on-active-recipe') {
      if (before === true && after !== true) loosenedSchema(pathName, marker);
    } else if (marker === 'x-caelos-recipe-tier') {
      if (before !== undefined && !isDeepStrictEqual(after, before)) loosenedSchema(pathName, marker);
    } else if (!isDeepStrictEqual(after, before)) {
      loosenedSchema(pathName, marker, '; its tightening direction is unknown');
    }
  }

  for (const keyword of tightenOnlyKeywords) {
    const before = prior[keyword];
    const after = next[keyword];
    if (keyword === 'required') {
      if (before === undefined) continue;
      for (const name of before) {
        if (!Array.isArray(after) || !after.includes(name)) loosenedSchema(pathName, keyword, ` by removing ${name}`);
      }
    } else if (keyword === 'enum') {
      if (before !== undefined && (!Array.isArray(after) || after.some((value) => !includesDeep(before, value)))) {
        if (after === undefined && prior.const === undefined && next.const !== undefined) {
          throw new Error(
            `${schemaFile}: const on property path ${pathName} does not implement the base enum constraint; ` +
            'keyword enum was loosened; restore or tighten it',
          );
        }
        loosenedSchema(pathName, keyword);
      }
    } else if (keyword === 'minItems' || keyword === 'minLength') {
      if (before !== undefined && !(typeof after === 'number' && after >= before)) loosenedSchema(pathName, keyword);
    } else if (keyword === 'maxItems') {
      if (before !== undefined && !(typeof after === 'number' && after <= before)) loosenedSchema(pathName, keyword);
    } else if (keyword === 'pattern' || keyword === 'const') {
      if (before !== undefined && !isDeepStrictEqual(after, before)) loosenedSchema(pathName, keyword);
    } else if (keyword === 'additionalProperties') {
      if (before === false && after !== false) loosenedSchema(pathName, keyword);
    }
  }

  if (object(prior.items)) compareTightenOnlyRule(prior.items, next.items, `${pathName}.items`);
}

function compareTightenOnlySchema(previous, candidate) {
  compareTightenOnlyRule(previous, candidate, '<schema>');
  for (const [property, rule] of Object.entries(previous.properties ?? {})) {
    compareTightenOnlyRule(rule, candidate.properties?.[property], `properties.${property}`);
  }
}

function validatePaintFamilies(data, label) {
  if (!object(data) || !Object.keys(data).length || Object.values(data).some((family) =>
    !object(family) || !stringList(family.tokenTypes) || !stringList(family.pathFamilies))) {
    throw new Error(`${label}: expected tokenTypes and pathFamilies arrays for each paint family; fix the paint definitions`);
  }
  return data;
}

function paintFamilySets(data) {
  return {
    types: new Set(Object.values(data).flatMap((family) => family.tokenTypes)),
    paths: new Set(Object.values(data).flatMap((family) => family.pathFamilies)),
  };
}

export function validateCandidateRuleData(context, tree) {
  const candidateSchema = validateSchema(readCandidateJson(schemaFile, context), schemaFile);
  const candidatePaint = validatePaintFamilies(readCandidateJson(paintFile, context), paintFile);
  if (!tree) return;
  const baseFiles = treeFiles(tree, directory, context);
  if (baseFiles.has(schemaFile)) {
    const previous = validateSchema(readTreeJson(schemaFile, tree, context), `${schemaFile} at base ${tree}`);
    compareTightenOnlySchema(previous, candidateSchema);
  }
  if (baseFiles.has(paintFile)) {
    const previous = validatePaintFamilies(readTreeJson(paintFile, tree, context), `${paintFile} at base ${tree}`);
    for (const [name, family] of Object.entries(previous)) {
      if (!Object.hasOwn(candidatePaint, name)) {
        throw new Error(`${paintFile}: paint family ${name} was removed; restore the family`);
      }
      for (const tokenType of family.tokenTypes) {
        if (!candidatePaint[name].tokenTypes.includes(tokenType)) {
          throw new Error(`${paintFile}: tokenType ${tokenType} was removed from ${name}; restore it`);
        }
      }
      for (const pathFamily of family.pathFamilies) {
        if (!candidatePaint[name].pathFamilies.includes(pathFamily)) {
          throw new Error(`${paintFile}: pathFamily ${pathFamily} was removed from ${name}; restore it`);
        }
      }
    }
  }
}

export function guardBaseNone({ base, candidate, gitRoot }) {
  if (base !== 'none') return;
  let hasCommit = true;
  try {
    hasCommit = Boolean(git({ gitRoot }, ['rev-list', '-n', '1', '--all']).trim());
  } catch {
    hasCommit = true;
  }
  if (!process.env.CAELOS_CATALOG_GIT_ROOT || hasCommit ||
      path.resolve(candidate) !== path.resolve(process.cwd())) {
    throw new Error("--base none is only for a repository's first commit; pass --base <ref>");
  }
}

export function readCatalog(context, tree) {
  let files;
  if (tree) {
    files = [...treeFiles(tree, directory, context)].map((file) => file.slice(directory.length + 1));
  } else {
    const catalogPath = regularCandidatePath(context, directory).absolute;
    try {
      files = readdirSync(catalogPath);
    } catch {
      throw new Error(`${directory}: missing tier files; restore the catalog inputs`);
    }
  }
  const catalog = { entries: [], tokens: [], files: files.filter((file) => tierFile.test(file)).sort() };
  if (!catalog.files.length) throw new Error(`${directory}: missing tier files; restore the catalog inputs`);

  function visit(node, segments, tier, file, recipe) {
    const name = segments.join('.');
    if (!object(node)) throw new Error(`${file} entry ${name}: expected a catalog object; restore its record`);
    const token = Object.hasOwn(node, '$value');
    const group = isRecipeRecord(tier, segments);
    if (group) recipe = name;
    if (token || group) catalog.entries.push({ name, tier, file, node, group });
    if (token) {
      catalog.tokens.push({ name, tier, recipe: recipe ?? name, segments, node });
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$')) visit(child, [...segments, key], tier, file, recipe);
    }
  }

  for (const file of catalog.files) {
    const relative = `${directory}/${file}`;
    visit(tree ? readTreeJson(relative, tree, context) : readCandidateJson(relative, context), [], Number(file.slice(0, 2)), file);
  }
  return catalog;
}

function paintIndex(catalog, families) {
  const byName = new Map();
  for (const token of catalog.tokens) {
    if (!byName.has(token.name)) byName.set(token.name, []);
    byName.get(token.name).push(token);
  }
  const memo = new Map();
  function isPaint(token, visiting = new Set()) {
    if (memo.has(token)) return memo.get(token);
    if (visiting.has(token)) return false;
    const next = new Set(visiting).add(token);
    const segments = token.tier === 0 ? token.segments.slice(1) : token.segments.slice(3);
    const words = segments.flatMap((segment) => segment.toLowerCase().split(/[-_]+/).filter(Boolean));
    let result = families.types.has(token.node.$type) || words.some((word) => families.paths.has(word));
    if (!result) {
      result = (byName.get(alias(token)) ?? []).some((candidate) => isPaint(candidate, next));
    }
    memo.set(token, result);
    return result;
  }
  // Stop at the first Tier 0 name. A theme role has one identity even if its
  // dark and light definitions point at different foundation colours.
  const owners = new Map();
  function resolve(token, seen = new Set()) {
    if (token.tier === 0) return token;
    if (seen.has(token)) return;
    seen.add(token);
    const definitions = byName.get(alias(token));
    if (!definitions?.length) return;
    const [first] = definitions;
    if (definitions.length > 1 && !definitions.every((candidate) =>
      candidate.tier === 0 && candidate.node.$type === first.node.$type)) return;
    return resolve(first, seen);
  }
  for (const slot of catalog.tokens) {
    if (slot.tier !== 1 && slot.tier !== 2) continue;
    const root = resolve(slot);
    if (!root || !isPaint(root)) continue;
    if (!owners.has(root.name)) owners.set(root.name, []);
    owners.get(root.name).push(slot);
  }
  return { byName, isPaint, owners, resolve, families };
}

function alias(token) {
  const value = token.node.$value;
  return typeof value === 'string' ? /^\{([^{}]+)\}$/.exec(value)?.[1] : undefined;
}

// A dimension alone cannot distinguish a radius from a font size. Use explicit
// property words where present. Never compare the rendered number or colour.
function wrongProperty(token, root) {
  if (token.node.$type && token.node.$type !== root.node.$type) return true;
  const name = token.segments.slice(3).join('-').toLowerCase().replaceAll('_', '-');
  const property = name.split('-').at(-1);
  const family = root.segments[1];
  if (['color', 'colour'].includes(property)) return root.node.$type !== 'color';
  if (['opacity', 'alpha'].includes(property)) return family !== 'opacity';
  if (['radius', 'blur'].includes(property)) return property !== family;
  if (name.endsWith('border-width') || name.endsWith('edge-width')) return family !== 'border';
  if (name.endsWith('line-height')) return family !== 'type' || root.segments[2] !== 'line';
  if (['size', 'line', 'weight', 'family', 'tracking'].includes(property)) {
    return family !== 'type' || property !== root.segments[2];
  }
  return false;
}

function paintError(token, paint, madeOf) {
  const target = alias(token);
  const slot = paint.byName.get(target)?.[0];
  const root = paint.resolve(token);
  if (!root || !paint.isPaint(root) || slot.tier > 2) {
    return 'use a single resolved paint reference to Tier 0 or its Tier 1 or 2 owner';
  }
  const colour = root.node.$type === 'color' || root.segments[1] === 'color';
  if (colour && (!root.name.startsWith('sys.') || root.node.$type !== 'color')) {
    return 'use a sys.* theme role for color';
  }
  if (!colour && !root.name.startsWith('base.')) return 'use a base.* foundation for non-color paint';
  if (wrongProperty(token, root)) return 'wrong paint property for ' + root.name + '; review the intended job';
  const owners = paint.owners.get(root.name) ?? [];
  if (slot.tier === 0) {
    if (owners.length) {
      const names = owners.map((owner) => owner.name).sort().join(', ');
      return root.name + ' already has lower-tier owners: ' + names +
        '. Reuse the same job via its recipe in madeOf. For a different job name a Tier 1 role. Review ambiguous matches.';
    }
    if (!madeOf.includes(target)) return 'list the direct reference ' + target + ' in madeOf';
    return;
  }
  if (slot.segments[1] !== 'shared' && slot.segments[1] !== token.segments[1]) {
    return 'review cross-scope reuse of ' + slot.name + '; choose a shared or matching owner';
  }
  if (!madeOf.includes(slot.recipe)) return 'list the owner ' + slot.recipe + ' in madeOf';
  // Reuse through madeOf needs no local paint slot. If a recipe exposes one,
  // keep its named job. A generic property such as opacity is not evidence
  // that a graph and an alert edge have the same purpose.
  const local = token.segments.slice(3).join('-');
  const job = slot.segments.slice(3).join('-');
  const qualified = slot.segments.slice(2).join('-');
  const ambiguous = paint.families.paths.has(job) || !job || owners.some((owner) =>
    owner !== slot && owner.segments.slice(3).join('-') === job);
  if (local !== qualified && (local !== job || ambiguous)) {
    return 'review ambiguous or wrong-purpose reuse of ' + slot.name +
      '; reuse its named job or name a different Tier 1 role';
  }
}

function materialRecord(node, ignored) {
  if (Array.isArray(node)) return node.map((item) => materialRecord(item, ignored));
  if (!object(node)) return node;
  const result = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, materialRecord(value, ignored)]));
  if (object(result.$extensions?.[extension])) {
    const fields = result.$extensions[extension];
    for (const key of ignored) delete fields[key];
    if (!Object.keys(fields).length) delete result.$extensions[extension];
    if (!Object.keys(result.$extensions).length) delete result.$extensions;
  }
  return result;
}

// Stating a platform where none was stated says which interface uses a value. It changes no look, so the
// changed-entry rule does not count it. Changing or removing a stated platform still counts.
function withoutNewPlatforms(node, previous) {
  if (!object(node)) return node;
  const result = Object.fromEntries(Object.entries(node).map(([key, value]) =>
    [key, withoutNewPlatforms(value, previous?.[key])]));
  if (object(result.$extensions?.[extension]) && previous?.$extensions?.[extension]?.platform === undefined) {
    delete result.$extensions[extension].platform;
  }
  return result;
}

function pairedEntries(file, catalog, context) {
  if (!file) return new Set();
  const data = readCandidateJson(file, context);
  const names = Array.isArray(data) ? data : object(data) ? Object.values(data) : null;
  if (!stringList(names)) throw new Error(`${file}: expected entry names or a need-to-entry map; fix the match file`);
  const paired = new Set(names.filter((name) => name !== 'none' && name !== 'none, new kind'));
  const known = new Set(catalog.entries.map((entry) => entry.name));
  for (const name of paired) {
    if (!known.has(name)) throw new Error(`${file} entry ${name}: unknown paired entry; select a catalog entry or record none`);
  }
  return paired;
}

export function readRequiredFields(source) {
  const ts = require('typescript');
  const parsed = ts.createSourceFile('template.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declarations = [];
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement) ||
        !statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ||
        (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === 'requiredFields') {
        declarations.push(declaration.initializer);
      }
    }
  }
  if (declarations.length !== 1 || !ts.isArrayLiteralExpression(declarations[0])) return undefined;
  const fields = [];
  for (const element of declarations[0].elements) {
    if (!ts.isStringLiteral(element) && !ts.isNoSubstitutionTemplateLiteral(element)) return undefined;
    fields.push(element.text);
  }
  return fields;
}

function templateFields() {
  const root = path.join(trustedRoot, 'templates');
  let entries;
  try {
    entries = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
  const templates = new Map();
  for (const entry of entries.filter((file) => file.isFile() && file.name.endsWith('.mjs'))) {
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(trustedRoot, file);
    const source = readFileSync(file, 'utf8');
    const requiredFields = readRequiredFields(source);
    if (requiredFields === undefined) {
      throw new Error(`${relative}: declare export const requiredFields = [<array of string literals>];`);
    }
    const kind = path.basename(entry.name, '.mjs');
    if (!stringList(requiredFields) || requiredFields.some((field) => field.split('.').some((segment) => !segment)) ||
        templates.has(kind)) {
      throw new Error(`${relative}: expected one template per kind exporting requiredFields; declare the recipe field paths in the template`);
    }
    templates.set(kind, requiredFields);
  }
  return templates;
}

function schemaError(value, rule) {
  if (rule.type === 'object' ? !object(value) : rule.type === 'array' ? !Array.isArray(value) : typeof value !== rule.type) {
    return `expected ${rule.type}`;
  }
  if (rule.enum && !rule.enum.includes(value)) return `use one of ${rule.enum.join(', ')}`;
  if (Object.hasOwn(rule, 'const') && !isDeepStrictEqual(value, rule.const)) return 'use the required constant value';
  if (rule.minLength !== undefined && value.trim().length < rule.minLength) return 'supply a non-empty string';
  if (rule.pattern && !new RegExp(rule.pattern).test(value)) return 'supply a structured identifier';
  if (rule.format === 'date-time') {
    const match = /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.exec(value);
    const parsed = match && new Date(value);
    if (!match || Number.isNaN(parsed.getTime())) return 'supply a date and time with a timezone';
    if (parsed.getUTCFullYear() !== Number(match[1]) || parsed.getUTCMonth() + 1 !== Number(match[2]) ||
        parsed.getUTCDate() !== Number(match[3])) return 'supply a real calendar date';
  }
  if (rule.minProperties !== undefined && Object.keys(value).length < rule.minProperties) {
    return 'describe the accepted contents as structured data';
  }
  if (rule.minItems !== undefined && value.length < rule.minItems) return 'list at least one lower-tier entry';
  if (rule.maxItems !== undefined && value.length > rule.maxItems) return `list no more than ${rule.maxItems} entries`;
  if (rule.required && rule.required.some((key) => !Object.hasOwn(value, key))) return 'supply every required property';
  if (rule.additionalProperties === false && Object.keys(value).length) return 'remove additional properties';
  if (rule.uniqueItems && value.some((item, index) => value.slice(0, index).some((prior) => isDeepStrictEqual(prior, item)))) {
    return 'remove duplicate items';
  }
  if (rule.items) {
    for (const item of value) {
      const reason = schemaError(item, rule.items);
      if (reason) return reason;
    }
  }
  return undefined;
}

function fieldValue(node, record, name) {
  const segments = name.split('.');
  let value = Object.hasOwn(record, segments[0]) ? record : node;
  for (const segment of segments) {
    if (!object(value) || !Object.hasOwn(value, segment)) return undefined;
    value = value[segment];
  }
  return value;
}

function proseField(name) {
  return /^(?:\$?description|note|notes|prose|instructions)$/i.test(name);
}

function hasProseSource(value, holder) {
  if (typeof value === 'string') {
    return !/^(?:label|text|title|placeholder)$/i.test(holder ?? '') && /\s/.test(value.trim());
  }
  if (Array.isArray(value)) return value.some((item) => hasProseSource(item));
  if (object(value)) {
    return Object.entries(value).some(([key, child]) => proseField(key) || hasProseSource(child, key));
  }
  return false;
}

async function checkRecipes(values) {
  const context = createContext(values);
  guardBaseNone(values);
  const hasBase = values.base !== 'none';
  const tree = hasBase ? baseTree(values.base, context) : undefined;
  validateCandidateRuleData(context, tree);
  const schema = validateSchema(readTrustedJson(schemaFile), schemaFile);
  const families = paintFamilySets(validatePaintFamilies(readTrustedJson(paintFile), paintFile));
  const ignored = Object.keys(schema.properties).filter((key) => schema.properties[key]['x-caelos-ignore-for-change'] === true);
  const current = readCatalog(context);
  const previous = tree ? readCatalog(context, tree) : { files: [], entries: [], tokens: [] };
  if (!hasBase) console.log('no base given: changed-entry rule skipped');
  for (const file of previous.files) {
    if (!current.files.includes(file)) throw new Error(`${directory}/${file}: missing tier input; restore the catalog file`);
  }
  const entriesAtBase = new Map(previous.entries.map((entry) => [`${entry.file}:${entry.name}`, entry.node]));
  const tierByName = new Map();
  for (const entry of current.entries.filter((record) => record.group || record.tier === 0)) {
    tierByName.set(entry.name, Math.min(tierByName.get(entry.name) ?? Infinity, entry.tier));
  }
  const matches = pairedEntries(values.paired, current, context);
  const templates = templateFields();
  const withCard = await entriesWithCard(context.candidate);
  const exceptions = exceptionNames(readCandidateJson(exceptionsFile, context), exceptionsFile);
  const paint = paintIndex(current, families);
  const recipes = new Map(current.entries.filter((entry) => entry.group).map((entry) => [entry.name, entry.node]));
  const previousTokens = new Map(previous.tokens.map((token) => [token.name, token]));
  const errors = [];

  for (const entry of current.entries) {
    const { name, node, tier, file, group } = entry;
    const say = (message) => errors.push(`tier ${tier} entry ${name}: ${message}`);
    const record = node.$extensions?.[extension];
    if (!object(record)) {
      say(`missing recipe record; add $extensions["${extension}"] with the required fields`);
      continue;
    }
    const old = entriesAtBase.get(`${file}:${name}`);
    const prior = old?.$extensions?.[extension];
    const paired = matches.has(name);
    // A status-only edit cannot grant or carry forward the partial exception.
    const crossesPartial = prior && !Object.hasOwn(record, 'kind') &&
      (prior.status === 'partial') !== (record.status === 'partial');
    const active = paired || crossesPartial ||
      (hasBase && (!old ||
        !isDeepStrictEqual(materialRecord(old, ignored), materialRecord(withoutNewPlatforms(node, old), ignored))));
    // Only an existing unpaired partial can retain a missing kind. Neither downgrading
    // a recipe nor dropping its declared template qualifies for this exception.
    const continuingPartial = !paired && prior?.status === 'partial' && record.status === 'partial' &&
      !Object.hasOwn(prior, 'kind');
    // An older record with no kind cannot get one: check:cards refuses a new field of the older format.
    // So a changed value inside it does not ask for a kind. A change of the record itself still does.
    const ownRecord = (entryNode) => materialRecord({ $extensions: entryNode.$extensions }, ignored);
    const onlyValuesChanged = !paired && !crossesPartial && object(prior) && !Object.hasOwn(prior, 'kind') &&
      isDeepStrictEqual(ownRecord(old), ownRecord(withoutNewPlatforms(node, old)));
    const required = new Set(schema.required);
    for (const [key, rule] of Object.entries(schema.properties)) {
      const recipeTier = rule['x-caelos-recipe-tier'];
      const requiredOnActive = rule['x-caelos-required-on-active-recipe'] === true &&
        !(key === 'kind' && (continuingPartial || onlyValuesChanged || withCard.has(name)));
      if (active && group && (requiredOnActive || tier >= rule['x-caelos-required-from-tier'])) {
        required.add(key);
      }
      if (!Object.hasOwn(record, key)) continue;
      if (recipeTier !== undefined && (!group || tier !== recipeTier)) {
        say(`${key} belongs on a tier ${recipeTier} shell; move the contents contract to that shell`);
      }
      const reason = schemaError(record[key], rule);
      if (reason) say(`${key} violates its schema; ${reason}`);
    }
    for (const key of required) {
      if (!Object.hasOwn(record, key)) say(`requires ${key}; add ${key} to the recipe record`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(schema.properties, key)) say(`${key} is not an allowed recipe property; remove it`);
      }
    }
    if (Array.isArray(record.madeOf)) {
      for (const dependency of record.madeOf) {
        if (typeof dependency !== 'string') continue;
        if (!(tierByName.get(dependency) < tier)) {
          say(`madeOf names ${dependency}, which is not a lower-tier entry; choose an existing entry below tier ${tier}`);
          continue;
        }
        if (tier >= 3 && tierByName.get(dependency) === 0 &&
            (paint.byName.get(dependency) ?? []).some((token) => paint.isPaint(token))) {
          const allowance = current.tokens.some((token) => token.recipe === name &&
            token.node.$value === `{${dependency}}`);
          if (!allowance) {
            say(`madeOf names ${dependency}, which is paint; use an exact unowned reference or list a tier 1 or 2 entry instead`);
          }
        }
      }
    }
    for (const field of templates.get(record.kind) ?? []) {
      const value = fieldValue(node, record, field);
      if (value === undefined || value === null || value === '') {
        if (active) say(`template requires ${field}; supply the structured recipe field`);
      } else if (field.split('.').some(proseField) || hasProseSource(value, field.split('.').at(-1))) {
        say(`template field ${field} uses prose as a source; supply structured identifiers, values, or references`);
      }
    }
  }

  for (const name of exceptions) {
    const candidates = paint.byName.get(name) ?? [];
    const token = candidates.find((candidate) => candidate.tier >= 3 && paint.isPaint(candidate));
    if (!token) {
      errors.push(`stale exception ${name}; remove it from ${exceptionsFile}`);
      continue;
    }
    const old = previousTokens.get(name);
    if (old && (!isDeepStrictEqual(old.node.$value, token.node.$value) || old.node.$type !== token.node.$type)) {
      errors.push(`tier ${token.tier} entry ${token.recipe}: ${name} changed; an excepted token may not change its paint; move it to tier 1 or 2`);
    }
  }
  for (const token of current.tokens.filter((candidate) => candidate.tier > 2 && paint.isPaint(candidate))) {
    if (exceptions.has(token.name)) continue;
    const madeOf = recipes.get(token.recipe)?.$extensions?.[extension]?.madeOf;
    const reason = paintError(token, paint, Array.isArray(madeOf) ? madeOf : []);
    if (reason) errors.push(`tier ${token.tier} entry ${token.recipe} declares paint token ${token.name}; ${reason}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Recipe schema and paint line passed.');
}

function run(command, args, cwd = trustedRoot) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`${command} stopped by ${result.signal}`);
  return result.status;
}

function tierDrift(script, candidate, context) {
  const trustedScript = path.resolve(trustedRoot, script);
  if (candidate) return run(process.execPath, [trustedScript, path.resolve(candidate)]);
  if (process.env.CAELOS_CATALOG_GIT_ROOT) return run(process.execPath, [trustedScript, process.cwd()]);
  const snapshot = mkdtempSync(path.join(tmpdir(), 'caelos-catalog-check-'));
  try {
    const root = realpathSync(trustedRoot);
    const tracked = new Set(git(context, ['ls-files', '--cached', '-z']).split('\0').filter(Boolean));
    const files = new Set(git(context, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean));
    for (const file of files) {
      let stat;
      try {
        const absolute = path.resolve(root, file);
        const parent = path.dirname(absolute);
        if (realpathSync(parent) !== parent) {
          if (tracked.has(file)) throw new Error(`${file}: tracked path uses a symlinked directory; replace it with a regular directory`);
          continue;
        }
        stat = lstatSync(absolute);
        if (stat.isSymbolicLink()) {
          if (!tracked.has(file)) continue;
          if (statSync(absolute).isDirectory()) {
            throw new Error(`${file}: tracked symlinked directory is unsupported; replace it with a regular directory`);
          }
        }
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (stat.isDirectory()) throw new Error(`${file}: expected a tracked file; cannot snapshot a directory entry`);
      const dest = path.join(snapshot, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(path.join(root, file), dest, { verbatimSymlinks: true });
    }
    return run(process.execPath, [trustedScript, snapshot]);
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
  }
}

function checkCatalog(args) {
  const separator = args.indexOf('--');
  const drift = args[0];
  const checks = separator < 0 ? [] : args.slice(1, separator);
  if (!drift || !checks.length || separator < 0) throw new Error('check:catalog: missing configured checks');
  const values = options(args.slice(separator + 1), ['--base', '--candidate', '--paired', '--baseline', '--git-root']);
  const context = createContext(values);
  const candidate = values.provided.has('--candidate') ? values.candidate : undefined;
  let status = tierDrift(drift, candidate, context);
  if (status) return status;
  for (const check of checks) {
    const checkArgs = ['--base', values.base];
    if (candidate) checkArgs.push('--candidate', values.candidate);
    if (values.provided.has('--git-root')) checkArgs.push('--git-root', values.gitRoot);
    if (check === 'check:recipes' && values.paired) checkArgs.push('--paired', values.paired);
    if (check === 'check:ratchet' && values.baseline) checkArgs.push('--baseline', values.baseline);
    status = run('npm', ['run', check, '--', ...checkArgs]);
    if (status) return status;
  }
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--catalog') process.exitCode = checkCatalog(args.slice(1));
    else await checkRecipes(options(args, ['--base', '--candidate', '--paired', '--git-root']));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
