#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { entriesWithCard, isRecipeRecord, object } from './check-recipes.mjs';
import { loadTemplates } from './generate-components.mjs';

const extension = 'app.caelos';
const baselineName = 'token_catalog/kind-baseline.json';
const compareCodeUnits = (left, right) => left < right ? -1 : left > right ? 1 : 0;

function options(args) {
  const values = { candidate: process.cwd(), writeBaseline: false };
  const paths = new Set(['--candidate', '--base', '--git-root']);
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--write-baseline') {
      values.writeBaseline = true;
      continue;
    }
    if (!paths.has(flag) || index + 1 >= args.length || args[index + 1].startsWith('--')) {
      throw new Error(`invalid argument ${flag}; use --candidate <directory> or --write-baseline`);
    }
    const value = args[index + 1];
    if (flag === '--candidate') values.candidate = value;
    index += 1;
  }
  values.candidate = path.resolve(values.candidate);
  return values;
}

function catalogKinds(candidate) {
  const catalogDirectory = path.join(candidate, 'token_catalog');
  const files = readdirSync(catalogDirectory)
    .filter((file) => /^0[2-5]-[\w.-]+\.tokens\.json$/u.test(file))
    .sort(compareCodeUnits);
  const entriesWithoutKind = [];
  const kinds = new Set();

  function visit(node, segments, tier) {
    if (!object(node)) return;
    if (isRecipeRecord(tier, segments)) {
      const recipe = node.$extensions?.[extension];
      if (object(recipe)) {
        const name = segments.join('.');
        if (typeof recipe.kind !== 'string' || recipe.kind.trim() === '') entriesWithoutKind.push(name);
        else kinds.add(recipe.kind);
      }
    }
    if (Object.hasOwn(node, '$value')) return;
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith('$')) visit(child, [...segments, key], tier);
    }
  }

  for (const file of files) {
    const tier = Number.parseInt(file.slice(0, 2), 10);
    const contents = JSON.parse(readFileSync(path.join(catalogDirectory, file), 'utf8'));
    visit(contents, [], tier);
  }
  return { entriesWithoutKind, kinds };
}

function readBaseline(file) {
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`${baselineName}: missing baseline; run check:kinds with --write-baseline`);
    }
    throw error;
  }
  if (!Array.isArray(baseline) || baseline.some((item) => typeof item !== 'string' || !item) ||
      new Set(baseline).size !== baseline.length) {
    throw new Error(`${baselineName}: expected an array of distinct non-empty strings`);
  }
  return baseline;
}

export function shrinkKindBaseline(root) {
  const baselineFile = path.join(root, baselineName);
  if (!existsSync(baselineFile)) return [];

  const baseline = readBaseline(baselineFile);
  const entriesWithoutKind = new Set(
    catalogKinds(root).entriesWithoutKind.map((entry) => `no-kind ${entry}`),
  );
  const removed = baseline.filter(
    (item) => item.startsWith('no-kind ') && !entriesWithoutKind.has(item),
  );
  if (removed.length) {
    const fixed = new Set(removed);
    writeFileSync(
      baselineFile,
      `${JSON.stringify(baseline.filter((item) => !fixed.has(item)), null, 2)}\n`,
    );
  }
  return removed;
}

async function checkKinds(values) {
  const { entriesWithoutKind, kinds } = catalogKinds(values.candidate);
  const templates = await loadTemplates(path.join(values.candidate, 'templates'));
  const noKind = entriesWithoutKind.sort(compareCodeUnits).map((entry) => `no-kind ${entry}`);
  const noTemplate = [...kinds]
    .filter((kind) => !templates.has(kind))
    .sort(compareCodeUnits)
    .map((kind) => `no-template ${kind}`);
  const actual = [...noKind, ...noTemplate];
  const baselineFile = path.join(values.candidate, baselineName);

  console.log(`check:kinds: entries without a kind: ${noKind.length}; kinds without a template: ${noTemplate.length}`);
  if (values.writeBaseline) {
    if (existsSync(baselineFile)) {
      throw new Error(`${baselineName}: refusing to overwrite the existing baseline; remove fixed items by hand`);
    }
    writeFileSync(baselineFile, `${JSON.stringify(actual, null, 2)}\n`);
    console.log(`check:kinds: wrote ${baselineName}`);
    return;
  }

  const baseline = readBaseline(baselineFile);
  const expected = new Set(baseline);
  const current = new Set(actual);
  const withCard = await entriesWithCard(values.candidate);
  const errors = [];
  for (const item of actual) {
    if (!expected.has(item) && !withCard.has(item.replace(/^no-kind /, ''))) {
      errors.push(`${item} is new; give the entry a kind with a template, or run the kind gate`);
    }
  }
  for (const item of baseline) {
    if (!current.has(item)) errors.push(`${item} is fixed; remove it from kind-baseline.json`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('check:kinds: shrink-only kind baseline passed');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    await checkKinds(options(process.argv.slice(2)));
  } catch (error) {
    console.error(`check:kinds: ${error.message}`);
    process.exitCode = 1;
  }
}
