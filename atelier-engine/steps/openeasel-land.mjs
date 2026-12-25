// Template-land step with the switch on: install each OpenEasel component the template
// step generated into the package, where template-land installs a template. The
// reviewed source goes to openeasel/<Name>.json beside templates/; npm run
// build:components then generates generated/components/<Name>.{js,d.ts,css} and the
// index export from it, and the step commits both. The build must reproduce, byte for
// byte, the files the template step generated and hashed in its manifest, and change
// no other generated file. No template kind is landed, so template-land.json lists none.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readJob, repositoryRoot } from '../lib/chain.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const generatedFiles = { js: 'components.js', 'd.ts': 'components.d.ts', css: 'components.css' };
const generatedFolder = path.join('generated', 'components');

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${label} cannot be read as JSON (${error.code ?? error.message}); rerun the step that writes it`);
  }
}

// Git runs in the checkout it is given, never in a repository a hook names in the environment.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_(?!AUTHOR_|COMMITTER_)/.test(key)));

function run(checkout, command, args) {
  const result = spawnSync(command, args, { cwd: checkout, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw new Error(`${command} ${args[0]} could not start: ${result.error.message}`);
  return result;
}

function generatedState(checkout) {
  const folder = path.join(checkout, generatedFolder);
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(files.map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => [path.relative(folder, file), sha256(readFileSync(file))]));
}

const changedFiles = (before, after) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file));

// Put each path back to HEAD, or remove it when HEAD lacks it, so a refused install
// leaves the package as it was and the step can run again.
function restore(checkout, files) {
  for (const file of files) {
    if (run(checkout, 'git', ['cat-file', '-e', `HEAD:${file}`]).status === 0) {
      run(checkout, 'git', ['restore', '--staged', '--worktree', '--source=HEAD', '--', file]);
    } else {
      run(checkout, 'git', ['rm', '-q', '--cached', '--ignore-unmatch', '--', file]);
      rmSync(path.join(checkout, file), { force: true });
    }
  }
}

export function openeaselLand({ jobFolder, checkout = repositoryRoot }) {
  const job = readJob(jobFolder);
  const drafts = readJson(path.join(jobFolder, 'template-drafts.json'), 'template-drafts.json');
  if (drafts?.generator !== 'openeasel' || !Array.isArray(drafts.components)) {
    throw new Error('template-drafts.json was not written by OpenEasel generation; rerun the template step with the switch on');
  }
  const request = readJson(path.join(jobFolder, 'openeasel.json'), 'openeasel.json');
  const sources = new Map((request.components ?? []).map((component) => [component?.name, component]));
  const components = drafts.components.map(({ name, status, files, manifest }) => {
    if (typeof name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
      throw new Error(`component name ${JSON.stringify(name)} is not PascalCase; rerun the template step`);
    }
    if (status !== 'clean') throw new Error(`${name} was refused at generation; there is nothing to land`);
    for (const file of Object.values(generatedFiles)) {
      if (typeof files?.[file] !== 'string' || sha256(files[file]) !== manifest?.files?.[file]) {
        throw new Error(`${name} ${file} does not match its manifest; regenerate it`);
      }
    }
    if (!sources.has(name)) throw new Error(`openeasel.json has no source for ${name}; rerun Integrate's request row`);
    const { recipe, styles, bindings, parents } = sources.get(name);
    const source = path.join('openeasel', `${name}.json`);
    const installed = Object.keys(generatedFiles).map((extension) => path.join(generatedFolder, `${name}.${extension}`));
    return { name, files, source, installed, body: { name, recipe, styles, bindings, ...(parents && { parents }) } };
  });

  const index = path.join(generatedFolder, 'index.ts');
  const touched = [...components.flatMap(({ source, installed }) => [source, ...installed]), index];
  const before = generatedState(checkout);
  let installed = false;
  try {
    mkdirSync(path.join(checkout, 'openeasel'), { recursive: true });
    for (const { source, body } of components) writeFileSync(path.join(checkout, source), `${JSON.stringify(body, null, 2)}\n`);
    const build = run(checkout, 'npm', ['run', 'build:components']);
    if (build.status !== 0) throw new Error(`npm run build:components exited ${build.status}: ${(build.stderr || build.stdout).trim()}`);
    const allowed = new Set(touched.filter((file) => file.startsWith(generatedFolder)).map((file) => path.basename(file)));
    const unrelated = changedFiles(before, generatedState(checkout)).filter((file) => !allowed.has(file));
    if (unrelated.length) throw new Error(`the build changed ${unrelated.map((file) => `generated/components/${file}`).join(', ')}, which belong to no landed component`);
    for (const { name, files, installed: paths } of components) {
      for (const [extension, file] of Object.entries(generatedFiles)) {
        const target = path.join(checkout, generatedFolder, `${name}.${extension}`);
        if (!existsSync(target) || readFileSync(target, 'utf8') !== files[file]) {
          throw new Error(`the build did not reproduce ${name} ${file} as generated; see ${paths.join(', ')}`);
        }
      }
    }
    for (const field of ['user.name', 'user.email']) {
      if (!run(checkout, 'git', ['config', '--get', field]).stdout.trim()) throw new Error('git commit identity is not configured');
    }
    let result = run(checkout, 'git', ['add', '--', ...touched]);
    if (result.status !== 0) throw new Error(`git add failed: ${result.stderr.trim()}`);
    result = run(checkout, 'git', ['commit', '--only', '-m', `engine: ${job.id} openeasel ${components.map(({ name }) => name).join(',')}`, '--', ...touched]);
    if (result.status !== 0) throw new Error(`git commit failed: ${(result.stderr || result.stdout).trim()}`);
    installed = true;
  } finally {
    if (!installed) {
      const changed = changedFiles(before, generatedState(checkout)).map((file) => path.join(generatedFolder, file));
      restore(checkout, [...new Set([...touched, ...changed])]);
    }
  }

  const landed = { generator: 'openeasel', platform: drafts.platform, landed: [],
    components: components.map(({ name, source, installed: paths }) => ({ name, source, installed: paths })) };
  writeFileSync(path.join(jobFolder, 'template-land.json'), `${JSON.stringify(landed, null, 2)}\n`);
  return landed;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--job');
  try {
    if (at < 0 || !args[at + 1]) throw new Error('arguments are invalid; use openeasel-land --job <folder>');
    openeaselLand({ jobFolder: path.resolve(args[at + 1]) });
  } catch (error) {
    console.error(`openeasel-land: ${error.message}`);
    process.exitCode = 2;
  }
}
