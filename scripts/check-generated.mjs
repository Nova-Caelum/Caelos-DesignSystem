import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildLock } from './build-lock.mjs';
import { COMPONENT_BUILDER, builderFiles, checkFiles, differingBuilderFiles, differingCheckFiles } from './builder-files.mjs';

const generatedDirectory = 'generated';
const lockFile = 'token_catalog/versions.lock.json';
const trustedRoot = fileURLToPath(new URL('..', import.meta.url));

// Each program of build:all in its order, the folder of its files, and how main runs it on the data of a candidate.
const BUILDS = [
  {
    program: 'style-dictionary.config.mjs',
    folder: 'generated/',
    how: (candidate, out) => ({ cwd: candidate, env: { CAELOS_TOKEN_SOURCES: '', CAELOS_TOKEN_OUTPUT: path.join(out, 'generated') } }),
  },
  {
    program: 'scripts/generate-slot-paint.mjs',
    folder: 'generated/slots/',
    how: (candidate, out) => ({ args: ['--catalog', path.join(candidate, 'token_catalog'), '--out', path.join(out, 'generated/slots')] }),
  },
  {
    program: COMPONENT_BUILDER,
    folder: 'generated/components/',
    how: (candidate, out) => ({
      args: ['--catalog', path.join(candidate, 'token_catalog'), '--templates', path.join(trustedRoot, 'templates'),
        '--openeasel', path.join(out, 'openeasel'), '--out', path.join(out, 'generated/components')],
    }),
  },
  {
    program: 'scripts/generate-main-chat-icon.mjs',
    folder: 'generated/icons/',
    how: (candidate, out) => ({ args: ['--root', candidate, '--out', out] }),
  },
];
// This check itself, and the program of the lock, which this check builds and compares apart. They write no file in generated/.
const OTHER_PROGRAMS = ['scripts/check-generated.mjs', 'scripts/build-lock.mjs'];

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

const cardFile = /^generated\/components\/(?:desktop|mobile)\//u;
const builtFiles = (root) => generatedFiles(root).filter((file) => file.startsWith(`${generatedDirectory}/`));

// The program that writes a file is the one with the longest folder. The tokens own every file that is in no other folder.
const ownerOf = (file) => BUILDS.filter(({ folder }) => file.startsWith(folder)).sort((a, b) => b.folder.length - a.folder.length)[0];

// Runs main's own program on the data of the candidate. A name or a path in that data can lead anywhere, so Node lets the
// program write in the folder `out` only, and lets it start no other program.
function buildAsMain({ program, how }, candidate, out) {
  const { args = [], env, cwd = trustedRoot } = how(candidate, out);
  const build = run(process.execPath, [
    '--permission', '--allow-fs-read=*', `--allow-fs-write=${out}/*`, path.join(trustedRoot, program), ...args,
  ], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
  if (build.status === 0) return;
  throw new Error(program === COMPONENT_BUILDER
    ? `main's builder cannot build the candidate's cards. Change the recipe card that is named below, run npm run build:all, and commit the result.\n${build.stderr}`
    : `main's ${program} cannot build its files from this candidate. Correct what is named below in the catalog, run npm run build:all, and commit the result.\n${build.stderr}`);
}

// What is wrong with a file of the candidate, and the next step. Nothing when main builds the same file.
function wrongFile(file, { committed, built, candidate, out }) {
  const same = () => readFileSync(path.join(candidate, file)).equals(readFileSync(path.join(out, file)));
  const build = 'run npm run build:all, and commit the result.';
  if (cardFile.test(file)) {
    const change = `Do not edit a component file. Change its recipe card or token, ${build}`;
    if (!built.has(file)) return ['component file has no card', `Delete it, or write its recipe card in recipes/. Then ${build}`];
    if (!committed.has(file)) return ['component file is missing', change];
    return same() ? null : ['component file differs from what its card builds', change];
  }
  if (!built.has(file)) return ['no build writes this file', 'Take it out. When a person wrote it, it belongs in src/, or it needs a card.'];
  if (!committed.has(file)) return ['built file is missing', 'Run npm run build:all, and commit the result.'];
  return same() ? null : ['built file differs from what main builds',
    `Undo the edit. To change this file, change the catalog or the card that it comes from, ${build}`];
}

// The files in generated/, built again by this checkout's programs and templates. The candidate is only read.
function compareCandidateFiles(candidate) {
  console.log('check:generated: candidate lock matches trusted rebuild');
  const known = [...BUILDS.map(({ program }) => program), ...OTHER_PROGRAMS];
  const unknown = checkFiles(trustedRoot).programs.find((program) => !known.includes(program));
  if (unknown) throw new Error(`build:all runs ${unknown}, and scripts/check-generated.mjs does not say how to run it on a candidate. Add it to BUILDS`);

  // A program that the candidate changes is not judged here. Then only the job `unit` compares its files on the pull
  // request, with the pull request's own check, so that check may not change too.
  const changedBuilder = differingBuilderFiles(trustedRoot, candidate);
  const changedCheck = differingCheckFiles(trustedRoot, candidate);
  const forUnit = BUILDS.map((build) => {
    const own = new Set(builderFiles(trustedRoot, build.program));
    return {
      ...build,
      // A new file in templates/ is in no list of main's own files.
      builder: build.program === COMPONENT_BUILDER ? changedBuilder : [...changedBuilder, ...changedCheck].filter((file) => own.has(file)),
      check: changedCheck.filter((file) => !own.has(file)),
    };
  }).filter(({ builder }) => builder.length);
  const refused = forUnit.filter(({ check }) => check.length);
  if (refused.length) {
    const { folder, builder, check } = refused.find(({ program }) => program === COMPONENT_BUILDER) ?? refused[0];
    console.error(`check:generated: the builder of ${folder} and the check of its files both differ from main's:
  builder: ${builder.join(', ')}
  check: ${check.join(', ')}
  When a builder changes, only the job unit can check the files that it writes, and it uses the check of this pull request. So the two may not change together.
  Split it into two pull requests, the check first. When you did not change these files, the branch is old: bring the branch up to date with main.`);
    return false;
  }
  for (const { folder, builder } of forUnit) {
    console.log(`check:generated: builder files differ from main's: ${builder.join(', ')}; ${folder} is checked on main after the merge`);
  }

  const committed = new Set(builtFiles(candidate));
  const builds = BUILDS.filter(({ program }) => !forUnit.some((item) => item.program === program)).filter(({ program, folder }) => {
    // A candidate from before the cards has no card to compare with.
    if (program !== COMPONENT_BUILDER || existsSync(path.join(candidate, 'recipes')) || [...committed].some((file) => cardFile.test(file))) return true;
    console.log(`check:generated: no recipe cards and no component files; ${folder} skipped`);
    return false;
  });
  const out = realpathSync(mkdtempSync(path.join(tmpdir(), 'check-generated-built-')));
  try {
    for (const build of builds) buildAsMain(build, candidate, out);
    const built = new Set(builtFiles(out));
    const files = [...new Set([...committed, ...built])].filter((file) => builds.includes(ownerOf(file))).sort();
    let clean = true;
    for (const file of files) {
      const wrong = wrongFile(file, { committed, built, candidate, out });
      if (!wrong) continue;
      console.error(`check:generated: ${wrong[0]}: ${file}\n  ${wrong[1]}`);
      clean = false;
    }
    if (clean) console.log(`check:generated: ${files.length} built files match what main builds from the candidate's cards and catalog`);
    const causes = changedCheck.filter((file) => file === 'package-lock.json' || file.startsWith('package.json "build:'));
    if (!clean && causes.length) {
      console.error(`  This pull request also changes ${causes.join(', ')}. When that is what changed a built file, main cannot build the file: ask Daniel to look at the change and to merge it.`);
    }
    return clean;
  } finally {
    rmSync(out, { recursive: true, force: true });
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
        if (!compareCandidateFiles(path.resolve(candidate))) process.exitCode = 1;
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
