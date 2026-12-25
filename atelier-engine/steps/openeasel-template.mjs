// Template step with the switch on (job.json "generator": "openeasel"): OpenEasel
// generation from recipe JSON and the catalog, in place of a model-drafted template.
//
// openeasel.json lists each component: its recipe, and the catalog role of each
// part, state and property (what Match and Integrate settled). Each component
// generates clean through OpenEasel's grammar, lint and emitted-CSS checks against
// this checkout's catalog, or is refused with every reason named. Nothing is invented.
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeCard } from '../lib/card-writer.mjs';
import { jobPlatform, readJob, repositoryRoot } from '../lib/chain.mjs';
import { generate } from '../lib/openeasel-generate.mjs';
import { hash, lint } from '../lib/openeasel-lint.mjs';
import { platformRefusal } from '../lib/openeasel-platform.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} cannot be read as JSON (${error.code ?? error.message}); write it and run again`);
  }
}

// One merged catalog: Tier 0 to 5 with one theme. Records and recipes are dark mode.
export function readCatalog(checkout = repositoryRoot, mode = 'dark') {
  return readCatalogDirectory(path.join(checkout, 'token_catalog'), mode);
}

export function readCatalogDirectory(directory, mode = 'dark') {
  const catalog = {};
  for (const file of readdirSync(directory).filter((name) => /^0[0-5]-[\w.-]+\.tokens\.json$/.test(name)).sort()) {
    const theme = /^00-semantic\.([\w-]+)\.tokens\.json$/.exec(file)?.[1];
    if (theme && theme !== mode) continue;
    for (const [group, node] of Object.entries(readJson(path.join(directory, file), file))) {
      if (group.startsWith('$')) continue;
      if (Object.hasOwn(catalog, group)) throw new Error(`catalog group ${group} is in two tier files; keep it in one`);
      catalog[group] = node;
    }
  }
  return catalog;
}

function reasonsOf(result) {
  const findings = [result.audit, result.output].flatMap((report) => report?.findings ?? []);
  const reasons = findings.map(({ rule, severity, subject, part }) => (
    `${rule} ${subject ?? part ?? ''}`.trim() + ` (${severity})`));
  return [...new Set([...reasons, ...(result.gaps ?? []).map(String)])];
}

// One component in, its files out, or every reason why not. A recipe card comes with
// the `recipes` it is one of and the `audit` of its catalog, and the card writer
// builds it. Any other component is an older recipe: its JSON is the reviewed input,
// so there is no source to validate, and the gate pins the catalog, bindings,
// parents and structure this generation used.
export function generateComponent(component, { platform, catalog, recipes, audit }) {
  if (recipes?.cards.get(component.id) === component) return writeCard(component, { recipes, platform, audit });
  const { name, recipe, styles = [], bindings = [], parents = {} } = component;
  if (!object(recipe)) {
    // Still audit the bound roles, so one refusal names everything the component lacks.
    const audit = lint({ type: 'ir', artifact: { recipe: { platform }, styles }, catalog, platform, bindings });
    return { name, status: 'refused', reasons: [
      `no recipe JSON: ${bindings.length} bound value(s) but nothing states the parts to generate`, ...reasonsOf({ audit })] };
  }
  if (recipe.platform !== platform) {
    return { name, status: 'refused', reasons: [`recipe platform ${JSON.stringify(recipe.platform)} is not the job's ${platform}`] };
  }
  const gate = { catalog: hash(catalog), bindings: hash(bindings), parents: hash(parents), status: 'clean', platform,
    ...(recipe.root && { structure: hash(recipe.root) }) };
  let result;
  try {
    result = generate({ ir: { recipe, styles, gate }, catalog, bindings, parents });
  } catch (error) {
    return { name, status: 'refused', reasons: [error.message] };
  }
  if (result.status !== 'clean') return { name, status: 'refused', reasons: reasonsOf(result) };
  return { name, status: 'clean', files: result.files, manifest: result.manifest };
}

export function openeaselTemplate({ jobFolder, checkout = repositoryRoot }) {
  const platform = jobPlatform(readJob(jobFolder));
  const refusal = platformRefusal(platform);
  if (refusal) throw new Error(`job.json platform: ${refusal}`);
  const request = readJson(path.join(jobFolder, 'openeasel.json'), 'openeasel.json');
  const names = (request?.components ?? []).map((component) => component?.name);
  if (!names.length || names.some((name) => typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name)) ||
      new Set(names).size !== names.length) {
    throw new Error('openeasel.json must list components, each with a unique PascalCase name; fix it and run again');
  }
  const catalog = readCatalog(checkout);
  const components = request.components.map((component) => generateComponent(component, { platform, catalog }));
  const drafts = { generator: 'openeasel', platform, catalog: hash(catalog), components };
  writeFileSync(path.join(jobFolder, 'template-drafts.json'), `${JSON.stringify(drafts, null, 2)}\n`);
  const refused = components.filter(({ status }) => status !== 'clean');
  if (refused.length) {
    throw new Error(`OpenEasel refused ${refused.length} of ${components.length} component(s): ${
      refused.map(({ name, reasons }) => `${name}: ${reasons.join('; ')}`).join(' | ')}`);
  }
  return drafts;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--job');
  try {
    if (at < 0 || !args[at + 1]) throw new Error('arguments are invalid; use openeasel-template --job <folder>');
    openeaselTemplate({ jobFolder: path.resolve(args[at + 1]) });
  } catch (error) {
    console.error(`openeasel-template: ${error.message}`);
    process.exitCode = 2;
  }
}
