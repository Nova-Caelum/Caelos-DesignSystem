// Two lists of files of this repo, read from the import lines each time and never typed: what a builder of generated/
// runs, and what the job `unit` runs to check the built files. The candidate is only read.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
// These files decide how GitHub and npm start that check. npm reads npm-shrinkwrap.json before package-lock.json.
const SETTINGS = ['.github/workflows/unit.yml', '.npmrc', 'npm-shrinkwrap.json', 'package-lock.json'];

function filesBelow(root, folder) {
  try {
    return readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

// The entry points with every file of this repo that they import.
function imported(root, entryPoints) {
  const { metafile } = require('esbuild').buildSync({
    absWorkingDir: root, entryPoints, bundle: true, write: false, outdir: 'unused', metafile: true,
    platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
  });
  return Object.keys(metafile.inputs);
}

export const COMPONENT_BUILDER = 'scripts/generate-components.mjs';

// The files of the component builder, which also loads templates/ by folder, or those of another program of build:all.
export function builderFiles(root, program = COMPONENT_BUILDER) {
  return [...imported(root, [program]), ...(program === COMPONENT_BUILDER ? filesBelow(root, 'templates') : [])].sort();
}

// The scripts of package.json that the check runs, their programs, and every file that these load, without the component
// builder's own files. The check starts build:all by itself. A line of another form stops the check, so that no program is left out.
export function checkFiles(root) {
  const lines = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  const scripts = ['check:generated', 'build:all'];
  const programs = [];
  for (const name of scripts) {
    for (const step of String(lines[name]).split(' && ')) {
      const [, script, program] = /^(?:npm run ([\w:-]+)|node ([\w./-]+))$/u.exec(step) ?? [];
      if (!script && !program) {
        throw new Error(`package.json "${name}": the check cannot read which files "${step}" runs. ` +
          'Write it as node <file> or npm run <script>, or teach scripts/builder-files.mjs the new form');
      }
      if (program) programs.push(program);
      else if (!scripts.includes(script)) scripts.push(script);
    }
  }
  const builder = new Set(builderFiles(root));
  return { scripts, programs, files: imported(root, programs).filter((file) => !builder.has(file)).sort() };
}

// The bytes of a regular file, null for a link or a folder, and undefined when nothing is there.
function bytes(file) {
  try {
    return lstatSync(file).isFile() ? readFileSync(file) : null;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
}

// Not byte for byte the same. A link or a folder is never the same, and a file that both do not have is.
function differs(trusted, candidate, file) {
  const [ours, theirs] = [trusted, candidate].map((root) => bytes(path.join(root, file)));
  if (ours === undefined && theirs === undefined) return false;
  return !ours || !theirs || !ours.equals(theirs);
}

// The builder files that the candidate changes.
export function differingBuilderFiles(trusted, candidate) {
  const files = new Set([...builderFiles(trusted), ...filesBelow(candidate, 'templates')]);
  return [...files].sort().filter((file) => differs(trusted, candidate, file));
}

function scriptLines(root) {
  try {
    return JSON.parse(bytes(path.join(root, 'package.json'))).scripts ?? {};
  } catch {
    return {}; // Not readable, so no line is the same.
  }
}

// What the candidate changes of the check itself: files, and lines of package.json.
export function differingCheckFiles(trusted, candidate) {
  const { scripts, files } = checkFiles(trusted);
  // Node looks for a package beside the file that imports it first, and npm ci cleans only the folder at the root.
  const packages = new Set();
  for (const file of [...builderFiles(trusted), ...files]) {
    for (let folder = path.posix.dirname(file); folder !== '.'; folder = path.posix.dirname(folder)) packages.add(`${folder}/node_modules`);
  }
  const [ours, theirs] = [trusted, candidate].map(scriptLines);
  return [
    ...[...files, ...SETTINGS, ...packages].filter((file) => differs(trusted, candidate, file)),
    ...scripts.flatMap((name) => [name, `pre${name}`, `post${name}`]).filter((name) => ours[name] !== theirs[name])
      .map((name) => `package.json "${name}"`),
  ];
}
