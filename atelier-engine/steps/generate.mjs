import { spawnSync } from 'node:child_process';
import {
  existsSync, readFileSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLockContext } from '../../scripts/build-lock.mjs';
import { shrinkKindBaseline } from '../../scripts/check-kinds.mjs';
import { loadTemplates } from '../../scripts/generate-components.mjs';

const appExtension = 'app.caelos';
const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const catalogDirectory = path.join(repositoryRoot, 'token_catalog');
const catalogSchema = path.join(catalogDirectory, 'recipe.schema.json');
const tierFilePattern = /^0[0-5]-.*\.tokens\.json$/u;

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${label} could not be read as JSON: ${error.message}; fix ${label} and run generate again`);
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function catalogFiles() {
  const names = readdirSync(catalogDirectory).filter((name) => tierFilePattern.test(name)).sort();
  if (!names.length) fail('the catalog has no tier files; restore token_catalog and run generate again');
  return names.map((name) => {
    const file = path.join(catalogDirectory, name);
    return { file, name, tier: Number.parseInt(name.slice(0, 2), 10), value: readJson(file, name), dirty: false };
  });
}

function entryAt(root, segments) {
  let current = root;
  for (const segment of segments) {
    if (!object(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

export function entryMatches(catalog, segments) {
  return catalog
    .map((input) => ({ input, entry: entryAt(input.value, segments) }))
    .filter(({ entry }) => entry !== undefined);
}

function validateDraft(draft, jobId) {
  if (!object(draft) || typeof draft.entry !== 'string' || !draft.entry.trim()) {
    fail('a draft has no entry name; fix Integrate output and run generate again');
  }
  const segments = draft.entry.split('.');
  if (segments.length !== 3 || segments.some((segment) => !segment)) {
    fail(`draft ${draft.entry} is not a three-segment catalog entry; fix Integrate output and run generate again`);
  }
  if (!Number.isInteger(draft.tier) || draft.tier < 0 || draft.tier > 5) {
    fail(`draft ${draft.entry} has invalid tier ${JSON.stringify(draft.tier)}; fix Integrate output and run generate again`);
  }
  if (!object(draft.recipe)) {
    fail(`draft ${draft.entry} has no recipe object; fix Integrate output and run generate again`);
  }
  if (draft.recipe.lifecycle !== 'draft') {
    fail(`draft ${draft.entry} must have lifecycle "draft"; fix Integrate output and run generate again`);
  }
  if (draft.recipe.draftedBy !== jobId) {
    fail(`draft ${draft.entry} has draftedBy ${JSON.stringify(draft.recipe.draftedBy)}, not job ${jobId}; fix Integrate output and run generate again`);
  }
  return segments;
}

function matchingNewEntryFile(catalog, draft, segments) {
  const candidates = catalog.filter((input) => input.tier === draft.tier && Object.hasOwn(input.value, segments[0]));
  if (candidates.length !== 1) {
    const detail = candidates.length ? `matched ${candidates.map(({ name }) => name).join(', ')}` : 'matched no file';
    fail(`new draft ${draft.entry} ${detail} at tier ${draft.tier}; fix Integrate output so its tier and first path segment select one catalog file`);
  }
  return candidates[0];
}

function installRecipe(entry, recipe) {
  if (!object(entry)) fail('the target catalog entry is not an object; fix the catalog entry and run generate again');
  if (!object(entry.$extensions)) entry.$extensions = {};
  const current = entry.$extensions[appExtension];
  if (current !== undefined && !object(current)) {
    fail(`the target catalog entry has a non-object ${appExtension} extension; fix the catalog entry and run generate again`);
  }
  entry.$extensions[appExtension] = { ...(current ?? {}), ...recipe };
}

function copyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function rememberLanding(landings, input, segments, entry) {
  const name = segments.join('.');
  if (!landings.has(name)) {
    landings.set(name, {
      input,
      segments,
      existed: entry !== undefined,
      original: entry === undefined ? undefined : copyJson(entry),
    });
  }
}

function applyDrafts(catalog, drafts, jobId) {
  const landings = new Map();
  for (const draft of drafts) {
    const segments = validateDraft(draft, jobId);
    const matches = entryMatches(catalog, segments);
    if (matches.length > 1) {
      fail(`draft ${draft.entry} exists in more than one catalog file; fix the catalog duplication before running generate again`);
    }

    if (draft.case === 'complete-existing') {
      if (matches.length === 0) {
        fail(`complete-existing draft ${draft.entry} does not exist in the catalog; fix Integrate's output to name an existing entry or use new-entry`);
      }
      if (matches[0].input.tier !== draft.tier) {
        fail(`complete-existing draft ${draft.entry} says tier ${draft.tier}, but the entry is in tier ${matches[0].input.tier}; fix Integrate's output`);
      }
      rememberLanding(landings, matches[0].input, segments, matches[0].entry);
      installRecipe(matches[0].entry, draft.recipe);
      matches[0].input.dirty = true;
      continue;
    }

    if (draft.case === 'new-entry' && matches.length) {
      fail(`new-entry draft ${draft.entry} already exists in the catalog; fix Integrate's output to use complete-existing`);
    }
    if (draft.case !== 'new-entry' && draft.case !== 'paint-support') {
      fail(`draft ${draft.entry} has unknown case ${JSON.stringify(draft.case)}; fix Integrate output and run generate again`);
    }
    if (matches.length) {
      if (matches[0].input.tier !== draft.tier) {
        fail(`paint-support draft ${draft.entry} says tier ${draft.tier}, but the entry is in tier ${matches[0].input.tier}; fix Integrate's output`);
      }
      rememberLanding(landings, matches[0].input, segments, matches[0].entry);
      installRecipe(matches[0].entry, draft.recipe);
      matches[0].input.dirty = true;
      continue;
    }

    const input = matchingNewEntryFile(catalog, draft, segments);
    const parent = entryAt(input.value, segments.slice(0, -1));
    if (!object(parent)) {
      fail(`new draft ${draft.entry} has no existing parent ${segments.slice(0, -1).join('.')} in ${input.name}; fix Integrate output and run generate again`);
    }
    rememberLanding(landings, input, segments, undefined);
    const entry = {};
    installRecipe(entry, draft.recipe);
    parent[segments.at(-1)] = entry;
    input.dirty = true;
  }
  return landings;
}

// Reuse the Integrate landing operation. Keep sibling leaves and unrelated
// metadata intact. Validation and discovery gate the subsequent snapshot.
export function landSharedRecipe(tiers, draft, jobId) {
  const copy = structuredClone(tiers);
  const catalog = Object.entries(copy).map(([name, value]) => {
    if (!tierFilePattern.test(name) && name !== '06-regions.tokens.json') fail('invalid tier filename');
    return {name, value, tier: Number(name.slice(0,2))};
  });
  const existing = entryMatches(catalog, validateDraft(draft, jobId));
  if (existing.some(({entry}) => entry.$extensions?.[appExtension]?.lifecycle === 'promoted')) {
    fail('promoted recipes require review');
  }
  applyDrafts(catalog, [structuredClone(draft)], jobId);
  return copy;
}

// Typed token proposals have a variable path depth, unlike component recipes.
// Land on an isolated catalog snapshot. Never accept a caller-supplied filename.
export function landToken(tiers, { path: name, token, sibling, dependencies }, provenance) {
  const catalog = Object.entries(structuredClone(tiers)).map(([file, value]) => {
    if (!tierFilePattern.test(file) || path.basename(file) !== file) fail('invalid tier filename');
    return { name: file, value, tier: Number(file.slice(0, 2)) };
  });
  const segments = name.split('.');
  const parent = segments.slice(0, -1);
  const peers = entryMatches(catalog, sibling.split('.'));
  const input = matchingNewEntryFile(catalog, { entry: name, tier: 1 }, segments);
  const group = entryAt(input.value, parent);
  if (!object(group) || segments.some(s => !/^[A-Za-z][\w-]*$/.test(s) || s in Object.prototype || s === 'prototype') ||
      entryMatches(catalog, segments).length || peers.length !== 1 || peers[0].input !== input ||
      sibling.split('.').slice(0, -1).join('.') !== parent.join('.') ||
      peers[0].entry.$type !== token.$type || token.$value !== '{' + dependencies[1] + '}') {
    fail('invalid or duplicate typed landing');
  }
  const entry = copyJson(token);
  installRecipe(entry, { ...provenance, lifecycle: 'draft', gapFill: 'reference', siblings: [sibling], dependencies: dependencies.slice(1) });
  group[segments.at(-1)] = entry;
  return Object.fromEntries(catalog.map(({ name, value }) => [name, value]));
}

export function writeSnapshot(directory, tiers) {
  writeCatalog(Object.entries(tiers).map(([name, value]) => {
    if (!/^(?:0[0-5]-[\w.-]+|06-regions)\.tokens\.json$/.test(name)) fail('invalid tier filename');
    return { file: path.join(directory, name), value, dirty: true };
  }), { flag: 'wx', flush: true });
}

function writeCatalog(catalog, options) {
  for (const input of catalog.filter(({ dirty }) => dirty)) {
    writeFileSync(input.file, `${JSON.stringify(input.value, null, 2)}\n`, options);
  }
}

function processFailure(result, label, fix) {
  if (result.error) return `${label} could not start: ${result.error.message}; ${fix}`;
  if (result.signal) return `${label} stopped by ${result.signal}; ${fix}`;
  const detail = String(result.stderr || result.stdout || '').trim();
  return `${label} exited ${result.status}${detail ? `: ${detail}` : ''}; ${fix}`;
}

function run(command, args, label, fix) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) fail(processFailure(result, label, fix));
  return result;
}

function restoreLanding(landing) {
  const parent = entryAt(landing.input.value, landing.segments.slice(0, -1));
  if (!object(parent)) {
    fail(`cannot restore refused draft ${landing.segments.join('.')} because its catalog parent changed; restore the catalog entry and run generate again`);
  }
  const leaf = landing.segments.at(-1);
  if (landing.existed) parent[leaf] = copyJson(landing.original);
  else delete parent[leaf];
  landing.input.dirty = true;
}

async function checkAndRestoreDrafts(catalog, drafts, landings) {
  const refusedEntries = new Set();
  const reasonsByEntry = new Map();
  const refusalLine = /^tier ([0-5]) entry (.+?): .+$/u;
  const unknownReference = /^Unknown token reference: (.+)$/u;

  while (true) {
    const { changeResolver } = await buildLockContext(catalogDirectory, catalogSchema);
    const refusedThisPass = new Map();
    for (const draft of drafts.filter(({ entry }) => !refusedEntries.has(entry))) {
      try {
        changeResolver.resolveEntry(draft.entry);
      } catch (error) {
        const match = unknownReference.exec(error.message);
        if (!match) throw error;
        refusedThisPass.set(draft.entry, `unknown token reference {${match[1]}}`);
      }
    }
    if (!refusedThisPass.size) break;
    for (const [entry, reason] of refusedThisPass) {
      refusedEntries.add(entry);
      reasonsByEntry.set(entry, [reason]);
      restoreLanding(landings.get(entry));
    }
    writeCatalog(catalog);
  }

  function runRefusalCheck({ args, label, causes }) {
    for (let pass = 1; pass <= 3; pass += 1) {
      const result = spawnSync(process.execPath, args, {
        cwd: repositoryRoot,
        encoding: 'utf8',
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.status === 0) return;
      if (result.error || result.signal) {
        fail(processFailure(result, label, 'fix the checker execution failure, then run generate again'));
      }

      const output = String(result.stderr || result.stdout || '').trim();
      const found = causes(output);
      const unrelated = found.filter(({ entries }) => !entries.some((entry) => landings.has(entry)));
      const drafted = new Map();
      for (const cause of found) {
        for (const entry of cause.entries.filter((name) => landings.has(name) && !refusedEntries.has(name))) {
          drafted.set(entry, [...(drafted.get(entry) ?? []), cause.line]);
        }
      }
      if (result.status !== 1 || unrelated.length || !drafted.size) {
        fail(processFailure(result, label, `fix the unrelated catalog refusal, then run generate again`));
      }
      if (pass === 3) {
        fail(processFailure(result, `${label} after 3 passes`, 'fix the repeated catalog refusal, then run generate again'));
      }
      for (const [entry, reasons] of drafted) {
        refusedEntries.add(entry);
        reasonsByEntry.set(entry, reasons);
        restoreLanding(landings.get(entry));
      }
      writeCatalog(catalog);
    }
    fail(`${label} did not complete within 3 passes; fix the catalog refusal and run generate again`);
  }

  runRefusalCheck({
    args: [
      path.join(repositoryRoot, 'scripts', 'check-recipes.mjs'),
      '--base', 'HEAD',
      '--candidate', repositoryRoot,
      '--git-root', repositoryRoot,
    ],
    label: 'recipe check',
    causes(output) {
      return output.split(/\r?\n/u).filter(Boolean).map((line) => {
        const match = refusalLine.exec(line);
        return { line, entries: match ? [match[2]] : [] };
      });
    },
  });

  runRefusalCheck({
    args: [
      path.join(repositoryRoot, 'scripts', 'check-duplicates.mjs'),
      '--base', 'HEAD',
      '--candidate', repositoryRoot,
      '--git-root', repositoryRoot,
    ],
    label: 'duplicate check',
    causes(output) {
      const causesFound = [];
      for (const line of output.split(/\r?\n/u).filter(Boolean)) {
        const empty = /^(?:Added empty|Newly emptied) (?:entry|variant): (.+)$/u.exec(line);
        const duplicate = /^Duplicate (?:entries|variants): (.+)$/u.exec(line);
        const names = empty ? [empty[1]] : duplicate ? duplicate[1].split(' and ') : [];
        if (names.length) {
          causesFound.push({
            line,
            entries: names.map((name) => name.split('#')[0]),
          });
        }
      }
      return causesFound;
    },
  });

  return {
    landedDrafts: drafts.filter(({ entry }) => !refusedEntries.has(entry)),
    refusedDrafts: drafts
      .filter(({ entry }) => refusedEntries.has(entry))
      .map((draft) => ({
        entry: draft.entry,
        tier: draft.tier,
        case: draft.case,
        reasons: reasonsByEntry.get(draft.entry),
      })),
  };
}

function assertApprovedNewKindsHaveEntries(catalog, kindDecisions, gaps) {
  if (!Array.isArray(kindDecisions.needs)) return;
  const needsByKind = new Map();
  for (const { need, decision } of kindDecisions.needs) {
    const kind = typeof decision === 'string' ? /^new (.+)$/u.exec(decision)?.[1] : undefined;
    if (!kind) continue;
    needsByKind.set(kind, [...(needsByKind.get(kind) ?? []), need]);
  }
  if (!needsByKind.size) return;

  const counts = new Map();
  function countKinds(value) {
    if (!object(value)) return;
    const kind = value.$extensions?.[appExtension]?.kind;
    if (typeof kind === 'string') counts.set(kind, (counts.get(kind) ?? 0) + 1);
    for (const child of Object.values(value)) countKinds(child);
  }
  for (const { value } of catalog) countKinds(value);

  const recordedGaps = Array.isArray(gaps) ? gaps : [];
  const missing = [...needsByKind].filter(([kind]) => !counts.has(kind));
  if (!missing.length) return;
  fail(missing.map(([kind, needs]) => {
    const gap = recordedGaps.find((item) => needs.includes(item?.need) && typeof item.detail === 'string');
    const detail = gap ? gap.detail.slice(0, 200) : 'no gap recorded';
    return `generate step: approved new kind "${kind}" has no catalog entry (needs: ${needs.join(', ')}; integrate said: ${detail}). Next: give the kind a catalog entry (supply the missing values), or answer the kind gate differently.`;
  }).join('\n'));
}

function configuredIdentity() {
  for (const field of ['user.name', 'user.email']) {
    const result = spawnSync('git', ['config', '--get', field], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.status !== 0 || !result.stdout.trim()) {
      fail('git commit identity is not configured; set user.name and user.email, then run generate again');
    }
  }
}

function commitGeneratedOutput(jobId) {
  const paths = ['token_catalog', 'generated'];
  run('git', ['add', '--', ...paths], 'git add generated output', 'fix the repository index, then run generate again');
  const staged = spawnSync('git', ['diff', '--cached', '--quiet', '--', ...paths], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (staged.status === 0) return;
  if (staged.status !== 1) {
    fail(processFailure(staged, 'git staged output check', 'fix the repository index, then run generate again'));
  }
  configuredIdentity();
  run(
    'git', ['commit', '--only', '-m', `engine: ${jobId} drafts and generated components`, '--', ...paths],
    'git commit generated output',
    'fix the hook failure or configure user.name and user.email, then run generate again',
  );
}

function identifier(value) {
  const words = value
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean);
  const name = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
  return /^\d/u.test(name) ? `Component${name}` : name;
}

function generatedFiles(drafts) {
  const drafted = new Set(drafts.map(({ entry }) => entry));
  return [...drafted].flatMap((entry) => {
    const base = identifier(entry.split('.').at(-1));
    return ['tsx', 'css']
      .map((extension) => path.join('generated', 'components', `${base}.${extension}`))
      .filter((file) => existsSync(path.join(repositoryRoot, file)))
      .map((file) => file.split(path.sep).join('/'));
  }).sort();
}

function cssHasOnlyComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').trim() === '';
}

function exportedComponents(catalog, templates) {
  const directory = path.join(repositoryRoot, 'generated', 'components');
  const index = ['index.ts', 'shared.ts'].filter(file => existsSync(path.join(directory,file)))
    .map(file => readFileSync(path.join(directory,file), 'utf8')).join('\n');
  const exportPattern = /^export \{ ([A-Za-z_$][\w$]*) \} from ['"]\.\/([^'"]+)['"];$/gmu;
  const components = [];
  const usableComponents = [];
  const emptyComponents = [];
  for (const [, component, moduleName] of index.matchAll(exportPattern)) {
    if (component === moduleName + 'Members') continue;
    const source = readFileSync(path.join(directory, `${moduleName}.tsx`), 'utf8');
    const entries = [...source.matchAll(/data-entry=["']([^"']+)["']/gu)].map((match) => match[1]);
    const uniqueEntries = [...new Set(entries)];
    if (uniqueEntries.length !== 1) {
      fail(`generated component ${component} must contain exactly one data-entry value; fix the component generator and run generate again`);
    }
    const record = { entry: uniqueEntries[0], component };
    const kind = componentKind(catalog, record);
    const template = templates.get(kind);
    if (template?.shared) record.importFrom = "caelos-design-system-catalog/shared";
    const css = readFileSync(path.join(directory, `${moduleName}.css`), 'utf8');
    const empty = template?.contract?.contentSlot !== true
      && !/<svg(?:\s|>)/iu.test(source)
      && cssHasOnlyComments(css);
    components.push(record);
    if (empty) emptyComponents.push(record);
    else usableComponents.push(record);
  }
  return { components, usableComponents, emptyComponents };
}

function componentKind(catalog, component) {
  const matches = entryMatches(catalog, component.entry.split('.'));
  if (matches.length !== 1) return undefined;
  return matches[0].entry?.$extensions?.[appExtension]?.kind;
}

function mapNeeds(catalog, components, matchOutput, kindDecisions) {
  if (!Array.isArray(matchOutput.matches)) {
    fail('match.json matches is not an array; fix Match output and run generate again');
  }
  if (!Array.isArray(kindDecisions.needs)) {
    fail('kind-decisions.json needs is not an array; rerun the kind gate and generate again');
  }
  const byEntry = new Map(components.map((component) => [component.entry, component]));
  const byKind = new Map();
  for (const component of components) {
    const kind = componentKind(catalog, component);
    if (typeof kind === 'string' && !byKind.has(kind)) byKind.set(kind, component);
  }
  const decisions = new Map(kindDecisions.needs.map(({ need, decision }) => [need, decision]));

  return matchOutput.matches.flatMap(({ need, match }) => {
    const entryComponent = byEntry.get(match);
    if (entryComponent) {
      return [{ need, ...entryComponent, via: 'entry' }];
    }
    const kind = /^(?:reuse|extend|new) (.+)$/u.exec(decisions.get(need) ?? '')?.[1];
    const kindComponent = byKind.get(kind);
    if (kindComponent && kindComponent.entry === match) {
      return [{ need, ...kindComponent, via: 'kind' }];
    }
    return [{ need, entry: match, via: 'kept' }];
  });
}

async function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'generate' || !jobFolder) {
    fail('usage: generate.mjs generate --job <folder>; pass the generate step and its job folder');
  }
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const integrate = readJson(path.join(jobFolder, 'integrate.json'), 'integrate.json');
  const matchOutput = readJson(path.join(jobFolder, 'match.json'), 'match.json');
  const kindDecisions = readJson(path.join(jobFolder, 'kind-decisions.json'), 'kind-decisions.json');
  if (typeof job.id !== 'string' || !job.id) fail('job.json has no id; add the job id and run generate again');
  if (integrate.jobId !== job.id) {
    fail(`integrate.json names job ${JSON.stringify(integrate.jobId)}, not ${job.id}; fix Integrate output and run generate again`);
  }
  if (!Array.isArray(integrate.drafts)) fail('integrate.json drafts is not an array; fix Integrate output and run generate again');
  const dispositionsFile = path.join(jobFolder, 'dispositions.json');
  const requirementsFile = path.join(jobFolder, 'recipe-requirements.json');
  if (integrate.drafts.length === 0 && Array.isArray(integrate.gaps)
    && integrate.gaps.length === 0 && existsSync(dispositionsFile)
    && existsSync(requirementsFile)) {
    const dispositions = readJson(dispositionsFile, 'dispositions.json');
    const requirements = readJson(requirementsFile, 'recipe-requirements.json');
    const entryByNeed = new Map(matchOutput.matches?.map(({ need, match }) => [need, match]));
    const incompleteEntries = new Set((requirements.entries ?? [])
      .filter(({ needsKind, missingFields, unknownKind }) => (
        needsKind === true || unknownKind === true || missingFields?.length > 0
      ))
      .map(({ entry }) => entry));
    const fill = Array.isArray(dispositions?.rows)
      ? dispositions.rows.find(({ need, outcome }) => (
        outcome === 'fill' && incompleteEntries.has(entryByNeed.get(need))
      ))
      : undefined;
    if (fill) {
      const field = fill.field ?? fill.property ?? '(unnamed field)';
      fail(
        `generate step: integrate.json has empty drafts and gaps, dropping dispositions.json fill item for need ${JSON.stringify(fill.need)} field ${JSON.stringify(field)}. Next: re-run Integrate.`,
      );
    }
  }

  const catalog = catalogFiles();
  const catalogBeforeLanding = new Map(catalog.map(({ file }) => [file, readFileSync(file, 'utf8')]));
  let landed = false;
  try {
    const landings = applyDrafts(catalog, integrate.drafts, job.id);
    landed = true;
    writeCatalog(catalog);
    const { landedDrafts, refusedDrafts } = await checkAndRestoreDrafts(catalog, integrate.drafts, landings);
    assertApprovedNewKindsHaveEntries(catalog, kindDecisions, integrate.gaps);

    run('npm', ['run', 'build:all'], 'npm run build:all', 'fix the catalog draft or the unrelated build failure, then run generate again');
    const generated = run(
      process.execPath,
      [path.join(repositoryRoot, 'scripts', 'generate-components.mjs'), '--job', job.id],
      'component generator job mode',
      'fix the generator diagnostic in Integrate output, then run generate again',
    );
    let generatorResult;
    try {
      generatorResult = JSON.parse(generated.stdout.trim());
    } catch {
      fail('component generator job mode did not return one JSON object; fix the generator output and run generate again');
    }
    if (!Array.isArray(generatorResult.gaps) || !Array.isArray(generatorResult.generated)) {
      fail('component generator job mode returned JSON without generated and gaps arrays; fix the generator output and run generate again');
    }
    const templates = await loadTemplates(path.join(repositoryRoot, 'templates'));
    const { components, usableComponents, emptyComponents } = exportedComponents(catalog, templates);
    const result = {
      jobId: job.id,
      generated: generatedFiles(landedDrafts),
      components,
      emptyComponents,
      needComponents: mapNeeds(catalog, usableComponents, matchOutput, kindDecisions),
      gaps: generatorResult.gaps,
      refusedDrafts,
      kindBaselineRemoved: [],
    };
    if (landedDrafts.length) {
      result.kindBaselineRemoved = shrinkKindBaseline(repositoryRoot);
      commitGeneratedOutput(job.id);
    }
    writeFileSync(path.join(jobFolder, 'generated-components.json'), `${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    if (landed) {
      for (const [file, content] of catalogBeforeLanding) writeFileSync(file, content);
    }
    throw error;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await runAsStep(process.argv.slice(2));
  } catch (error) {
    console.error(`generate: ${error.message}`);
    console.error('Fix the named cause, then run generate again.');
    process.exitCode = 1;
  }
}
