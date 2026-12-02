import { spawnSync } from 'node:child_process';
import {
  existsSync, readFileSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appExtension = 'app.caelos';
const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const catalogDirectory = path.join(repositoryRoot, 'token_catalog');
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

function catalogFiles() {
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

function entryMatches(catalog, segments) {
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

function applyDrafts(catalog, drafts, jobId) {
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
      installRecipe(matches[0].entry, draft.recipe);
      matches[0].input.dirty = true;
      continue;
    }

    const input = matchingNewEntryFile(catalog, draft, segments);
    const parent = entryAt(input.value, segments.slice(0, -1));
    if (!object(parent)) {
      fail(`new draft ${draft.entry} has no existing parent ${segments.slice(0, -1).join('.')} in ${input.name}; fix Integrate output and run generate again`);
    }
    const entry = {};
    installRecipe(entry, draft.recipe);
    parent[segments.at(-1)] = entry;
    input.dirty = true;
  }
}

function writeCatalog(catalog) {
  for (const input of catalog.filter(({ dirty }) => dirty)) {
    writeFileSync(input.file, `${JSON.stringify(input.value, null, 2)}\n`);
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

function runAsStep(args) {
  const flag = args.indexOf('--job');
  const jobFolder = flag < 0 ? null : args[flag + 1];
  if (args[0] !== 'generate' || !jobFolder) {
    fail('usage: generate.mjs generate --job <folder>; pass the generate step and its job folder');
  }
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const integrate = readJson(path.join(jobFolder, 'integrate.json'), 'integrate.json');
  if (typeof job.id !== 'string' || !job.id) fail('job.json has no id; add the job id and run generate again');
  if (integrate.jobId !== job.id) {
    fail(`integrate.json names job ${JSON.stringify(integrate.jobId)}, not ${job.id}; fix Integrate output and run generate again`);
  }
  if (!Array.isArray(integrate.drafts)) fail('integrate.json drafts is not an array; fix Integrate output and run generate again');

  const catalog = catalogFiles();
  applyDrafts(catalog, integrate.drafts, job.id);
  writeCatalog(catalog);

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
  const result = {
    jobId: job.id,
    generated: generatedFiles(integrate.drafts),
    gaps: generatorResult.gaps,
  };
  commitGeneratedOutput(job.id);
  writeFileSync(path.join(jobFolder, 'generated-components.json'), `${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    runAsStep(process.argv.slice(2));
  } catch (error) {
    console.error(`generate: ${error.message}`);
    console.error('Fix the named cause, then run generate again.');
    process.exitCode = 1;
  }
}
