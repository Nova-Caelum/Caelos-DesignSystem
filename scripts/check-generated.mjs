import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildLock } from './build-lock.mjs';
import { differingBuilderFiles, differingCheckFiles } from './builder-files.mjs';

const generatedDirectory = 'generated';
const lockFile = 'token_catalog/versions.lock.json';
const trustedRoot = fileURLToPath(new URL('..', import.meta.url));

function candidateDirectory(args) {
  const index = args.indexOf('--candidate');
  return index < 0 ? undefined : args[index + 1];
}

function firstDifferingEntry(committed, rebuilt) {
  const committedEntries = committed?.entries;
  const rebuiltEntries = rebuilt?.entries;
  if (!committedEntries || typeof committedEntries !== 'object' || Array.isArray(committedEntries)) {
    return '<entries>';
  }
  for (const name of [...new Set([
    ...Object.keys(committedEntries), ...Object.keys(rebuiltEntries),
  ])].sort()) {
    if (!isDeepStrictEqual(committedEntries[name], rebuiltEntries[name])) return name;
  }
  return isDeepStrictEqual(committed, rebuilt) ? undefined : '<document>';
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
}

function generatedFiles(root) {
  const files = [];
  const directory = path.join(root, generatedDirectory);
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        files.push(path.relative(root, fullPath).split(path.sep).join('/'));
      } else {
        throw new Error(`generated output is not a regular file: ${path.relative(root, fullPath)}`);
      }
    }
  }
  try {
    // A link in its place would hide every file behind it from the comparison.
    if (!lstatSync(directory).isDirectory()) throw new Error(`${generatedDirectory} is not a folder. Restore it, and run npm run build:all`);
    visit(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    if (lstatSync(path.join(root, lockFile)).isFile()) files.push(lockFile);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files;
}

function stagedFiles(gitRoot) {
  const listed = run('git', [
    '-C', gitRoot, 'ls-files', '--stage', '-z', '--', `${generatedDirectory}/`, lockFile,
  ], { encoding: 'utf8' });
  if (listed.status !== 0) {
    if (listed.stderr) process.stderr.write(listed.stderr);
    throw new Error('could not read the staged generated files');
  }
  const files = new Map();
  for (const record of listed.stdout.split('\0').filter(Boolean)) {
    const match = /^(\d+) ([0-9a-f]+) ([0-3])\t([\s\S]+)$/u.exec(record);
    if (!match) throw new Error('could not parse a staged generated file');
    const [, , hash, stage, file] = match;
    if (stage !== '0') throw new Error(`staged generated file is conflicted: ${file}`);
    files.set(file, hash);
  }
  return files;
}

function buildOwnedGeneratedFiles(root) {
  const generated = path.join(root, generatedDirectory);
  const holdingDirectory = mkdtempSync(path.join(root, '.check-generated-owner-'));
  const original = path.join(holdingDirectory, generatedDirectory);
  let moved = false;
  try {
    try {
      if (lstatSync(generated).isDirectory()) {
        renameSync(generated, original);
        moved = true;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const build = run('npm', ['run', 'build:all'], { cwd: root, stdio: 'inherit' });
    if (build.status !== 0) throw new Error('could not determine generated-file ownership from a clean build');
    return new Set(generatedFiles(root).filter((file) => file.startsWith(`${generatedDirectory}/`)));
  } finally {
    rmSync(generated, { recursive: true, force: true });
    if (moved) renameSync(original, generated);
    rmSync(holdingDirectory, { recursive: true, force: true });
  }
}

function compareBuildToIndex(root, gitRoot, ownedGenerated) {
  const staged = stagedFiles(gitRoot);
  const built = new Set(generatedFiles(root));
  const files = [...new Set([...staged.keys(), ...built])].sort();
  let clean = true;
  const refuse = (problem, file, next) => {
    console.error(`check:generated: ${problem}: ${file}\n  ${next}`);
    clean = false;
  };
  for (const file of files) {
    if (file.startsWith(`${generatedDirectory}/`) && !ownedGenerated.has(file)) {
      refuse('generated file has no build owner', file, 'No build writes this file. When its card or token is gone, take the file out too. When a person wrote it, it belongs in src/, or it needs a card.');
      continue;
    }
    const hash = staged.get(file);
    if (!hash) {
      refuse('generated file is not staged', file, 'The build writes this file. Run npm run build:all, and git add it.');
      continue;
    }
    if (!built.has(file)) {
      refuse('staged generated file is not produced by the build', file, 'Run npm run build:all, and read why the build does not write this file.');
      continue;
    }
    const blob = run('git', ['-C', gitRoot, 'cat-file', 'blob', hash]);
    if (blob.status !== 0) throw new Error(`could not read staged generated file: ${file}`);
    if (!blob.stdout.equals(readFileSync(path.join(root, file)))) {
      refuse('built output differs from staged file', file, 'The build writes this file, so a change by hand is lost. Change its recipe card or token, run npm run build:all, and git add the result.');
    }
  }
  return clean;
}

function cardFiles(root) {
  return new Set(generatedFiles(root).filter((file) => /^generated\/components\/(?:desktop|mobile)\//u.test(file)));
}

// The card components, built again by this checkout's builder and templates. The candidate is only read.
function compareCandidateComponents(candidate) {
  const committed = cardFiles(candidate);
  // A candidate from before the cards has no card to compare with.
  if (!existsSync(path.join(candidate, 'recipes')) && !committed.size) {
    console.log('check:generated: candidate lock matches trusted rebuild; component outputs skipped');
    return true;
  }
  console.log('check:generated: candidate lock matches trusted rebuild');
  const differing = differingBuilderFiles(trustedRoot, candidate);
  if (differing.length) {
    // Then only the job `unit` compares the component files on the pull request, with the pull request's own check.
    const changedCheck = differingCheckFiles(trustedRoot, candidate);
    if (changedCheck.length) {
      console.error(`check:generated: the component builder and the check of its files both differ from main's:
  builder: ${differing.join(', ')}
  check: ${changedCheck.join(', ')}
  When the builder changes, only the job unit can check the component files, and it uses the check of this pull request. So the two may not change together.
  Split it into two pull requests, the check first. When you did not change these files, the branch is old: bring the branch up to date with main.`);
      return false;
    }
    console.log(`check:generated: builder files differ from main's: ${differing.join(', ')}; the component files are checked on main after the merge`);
    return true;
  }
  const temporary = mkdtempSync(path.join(tmpdir(), 'check-generated-cards-'));
  try {
    const build = run(process.execPath, [path.join(trustedRoot, 'scripts/generate-components.mjs'),
      '--catalog', path.join(candidate, 'token_catalog'), '--templates', path.join(trustedRoot, 'templates'),
      '--openeasel', path.join(temporary, 'openeasel'), '--out', path.join(temporary, 'generated/components'),
    ], { cwd: trustedRoot, encoding: 'utf8' });
    if (build.status !== 0) {
      throw new Error(`main's builder cannot build the candidate's cards. Change the recipe card that is named below, run npm run build:all, and commit the result.\n${build.stderr}`);
    }
    const built = cardFiles(temporary);
    let clean = true;
    for (const file of [...new Set([...committed, ...built])].sort()) {
      const change = 'Do not edit a component file. Change its recipe card or token, ';
      const [problem, next] = !built.has(file) ? ['component file has no card', 'Delete it, or write its recipe card in recipes/. Then ']
        : !committed.has(file) ? ['component file is missing', change]
          : readFileSync(path.join(candidate, file)).equals(readFileSync(path.join(temporary, file))) ? []
            : ['component file differs from what its card builds', change];
      if (!problem) continue;
      console.error(`check:generated: ${problem}: ${file}\n  ${next}run npm run build:all, and commit the result.`);
      clean = false;
    }
    if (clean) console.log(`check:generated: ${built.size} component files match a build of the candidate's cards`);
    return clean;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const candidate = candidateDirectory(args);
if (args.includes('--candidate')) {
  try {
    if (typeof candidate !== 'string' || !statSync(candidate).isDirectory()) throw new Error('not a directory');
  } catch {
    console.error(`check:generated: candidate directory does not exist: ${candidate}`);
    process.exitCode = 2;
  }
  if (!process.exitCode) {
    try {
      const catalog = path.join(candidate, 'token_catalog');
      const committed = JSON.parse(readFileSync(path.join(candidate, lockFile), 'utf8'));
      const rebuilt = await buildLock({
        catalog,
        schema: path.join(catalog, 'recipe.schema.json'),
      });
      const differing = firstDifferingEntry(committed, rebuilt);
      if (differing) {
        console.error(`check:generated: candidate lock differs from trusted rebuild at entry: ${differing}`);
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(`check:generated: could not rebuild candidate lock: ${error.message}`);
      process.exitCode = 1;
    }
    if (!process.exitCode) {
      try {
        if (!compareCandidateComponents(path.resolve(candidate))) process.exitCode = 1;
      } catch (error) {
        console.error(`check:generated: ${error.message}`);
        process.exitCode = 1;
      }
    }
  }
} else {
  const build = run('npm', ['run', 'build:all'], { cwd: process.cwd(), stdio: 'inherit' });
  if (build.status !== 0) {
    process.exitCode = build.status ?? 1;
  } else {
    try {
      const root = process.cwd();
      const gitRoot = path.resolve(process.env.CAELOS_CATALOG_GIT_ROOT || root);
      const ownedGenerated = buildOwnedGeneratedFiles(root);
      if (!compareBuildToIndex(root, gitRoot, ownedGenerated)) process.exitCode = 1;
    } catch (error) {
      console.error(`check:generated: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
