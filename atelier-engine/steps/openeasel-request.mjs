// Integrate's script row with the switch on (job.json "generator": "openeasel"). It runs
// after the model Integrate step and writes openeasel.json, the generation request, by
// joining:
//   - the committed gap-repair sign-off: a catalog role for each part and property;
//   - the job's records (semantic-scopes.json): the selector, state and condition of
//     each sign-off occurrence;
//   - the catalog: the purpose signed off for a component's part, state and property,
//     at /purposes/<Name>/<part>-<state>-<property>.
// Integrate's own output describes catalog entries, not part roles, so it is read only
// to pin it. No recipe is written: a recipe comes from a reviewed recipe JSON, and none
// is invented here. A value with no source is left out and listed.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { jobPlatform, readJob, repositoryRoot } from '../lib/chain.mjs';
import { platformRefusal } from '../lib/openeasel-platform.mjs';
import { selectorState } from '../lib/openeasel-states.mjs';
import { readCatalog } from './openeasel-template.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pascal = /^[A-Z][A-Za-z0-9]*$/;

function readBytes(file, label) {
  try {
    return readFileSync(file);
  } catch (error) {
    throw new Error(`${label} cannot be read (${error.code ?? error.message}); write it and run again`);
  }
}

function readJson(file, label) {
  const bytes = readBytes(file, label);
  try {
    return { bytes, value: JSON.parse(bytes.toString('utf8')) };
  } catch {
    throw new Error(`${label} is not valid JSON; fix it and run again`);
  }
}

const purposeAt = (catalog, name, key) => catalog.purposes?.[name]?.[key];

export function buildRequest({ platform, signoff, records, catalog }) {
  const declarations = new Map();
  for (const scope of records?.scopes ?? []) {
    for (const declaration of scope?.frame?.declarations ?? []) declarations.set(declaration.occurrence, declaration);
  }
  const components = new Map();
  const unplaced = [];
  for (const gap of signoff?.gaps ?? []) {
    const declaration = declarations.get(gap.occurrence);
    const selector = declaration?.selectors?.length === 1 ? declaration.selectors[0] : null;
    const state = selectorState(selector)?.state;
    const reason = !pascal.test(gap.component ?? '') ? 'the sign-off names no component'
      : !declaration ? 'the records hold no declaration for it'
        : !state ? `its selector ${JSON.stringify(declaration.selectors)} states no generation state`
          : null;
    if (reason) {
      unplaced.push({ occurrence: gap.occurrence, reason });
      continue;
    }
    const component = components.get(gap.component) ?? { name: gap.component, styles: [], bindings: [] };
    components.set(gap.component, component);
    const key = `${gap.part}-${state}-${gap.property}`;
    for (const { role } of gap.bindings ?? []) {
      if (!role) continue;
      component.bindings.push({
        part: gap.part, state, property: gap.property, selector,
        ...(declaration.condition?.length && { condition: declaration.condition }),
        pointer: `/styles/${component.styles.length}/role`,
        ...(purposeAt(catalog, gap.component, key) !== undefined && { purpose: `/purposes/${gap.component}/${key}` }),
      });
      component.styles.push({ node: gap.part, role: `{${role}}` });
    }
  }
  return { platform, components: [...components.values()], unplaced };
}

export function openeaselRequest({ jobFolder, checkout = repositoryRoot }) {
  const platform = jobPlatform(readJob(jobFolder));
  const refusal = platformRefusal(platform);
  if (refusal) throw new Error(`job.json platform: ${refusal}`);
  const integrate = readBytes(path.join(jobFolder, 'integrate.json'), 'integrate.json');
  const records = readJson(path.join(jobFolder, 'semantic-scopes.json'), 'semantic-scopes.json');
  const signoff = readJson(path.join(checkout, 'token_catalog', 'gap-repair.signoff.json'), 'token_catalog/gap-repair.signoff.json');
  const request = buildRequest({ platform, signoff: signoff.value, records: records.value, catalog: readCatalog(checkout) });
  const pins = { integrate: sha256(integrate), records: sha256(records.bytes), signoff: sha256(signoff.bytes) };
  const written = { ...request, pins };
  writeFileSync(path.join(jobFolder, 'openeasel.json'), `${JSON.stringify(written, null, 2)}\n`);
  return written;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--job');
  try {
    if (at < 0 || !args[at + 1]) throw new Error('arguments are invalid; use openeasel-request --job <folder>');
    openeaselRequest({ jobFolder: path.resolve(args[at + 1]) });
  } catch (error) {
    console.error(`openeasel-request: ${error.message}`);
    process.exitCode = 2;
  }
}
