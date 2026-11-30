import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = ['normal', 'empty', 'error'];
const skipped = new Set(['node_modules', '.git', '.next', 'dist', 'build']);

// A contract folder is lib/<name>-client/ that holds CONTRACT.md or answers/. Older client
// folders with neither are not contracts and are left alone.
function contractFolders(root) {
  const found = [];
  const visit = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || skipped.has(entry.name)) continue;
      const path = join(folder, entry.name);
      if (/-client$/.test(entry.name) && folder.endsWith('lib')
        && (existsSync(join(path, 'CONTRACT.md')) || existsSync(join(path, 'answers')))) found.push(path);
      else visit(path);
    }
  };
  visit(root);
  return found.sort();
}

// The call names are the members of `interface Calls`, read as text.
function callNames(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const start = text.search(/\binterface\s+Calls\b[^{]*\{/);
  if (start < 0) return null;
  let depth = 0, begin = -1, end = -1;
  for (let i = text.indexOf('{', start); i < text.length; i++) {
    if (text[i] === '{') { if (depth++ === 0) begin = i + 1; }
    else if (text[i] === '}' && --depth === 0) { end = i; break; }
  }
  if (end < 0) return null;
  const names = [];
  let member = '';
  depth = 0;
  const flush = () => {
    const name = member.trim().match(/^(?:readonly\s+)?(\w+)\s*\??\s*[(:<]/)?.[1];
    if (name) names.push(name);
    member = '';
  };
  for (const char of text.slice(begin, end)) {
    if ('({['.includes(char)) depth++;
    else if (')}]'.includes(char)) depth--;
    if ((char === ';' || char === '\n') && depth === 0) flush();
    else member += char;
  }
  flush();
  return names;
}

function checkFolder(folder, root) {
  const label = relative(root, folder) || folder;
  const problems = [];
  const types = join(folder, 'types.ts');
  const answers = join(folder, 'answers');
  if (!existsSync(types)) problems.push(`${label}: cannot read ${label}/types.ts; every contract folder needs it`);
  if (!existsSync(answers) || !statSync(answers).isDirectory()) {
    problems.push(`${label}: cannot read ${label}/answers; every contract folder needs it`);
  }
  if (problems.length) return problems;
  const calls = callNames(readFileSync(types, 'utf8'));
  if (!calls?.length) return [`${label}: types.ts has no calls; export them as \`interface Calls\``];
  const manifest = join(answers, 'index.ts');
  const manifestText = existsSync(manifest) ? readFileSync(manifest, 'utf8') : null;
  if (manifestText === null) problems.push(`${label}: answers/index.ts is missing; it imports every answer file`);
  for (const call of calls) {
    for (const kase of cases) {
      const file = `${call}.${kase}.json`;
      if (!existsSync(join(answers, file))) {
        problems.push(`${label}: call ${call} is missing its ${kase} answer (answers/${file})`);
      } else if (manifestText !== null && !manifestText.includes(`./${file}`)) {
        problems.push(`${label}: answers/index.ts does not import answers/${file} (call ${call}, ${kase} case)`);
      }
    }
  }
  return problems;
}

export function checkContract(root) {
  const folders = contractFolders(root);
  return { folders, problems: folders.flatMap((folder) => checkFolder(folder, root)) };
}

// Prints the result and returns the exit status.
export function reportContract(root) {
  const { folders, problems } = checkContract(root);
  if (!folders.length) {
    console.log(`check-contract: no contract folders found in ${root}; nothing to check`);
    return 0;
  }
  if (problems.length) {
    for (const problem of problems) console.error(`check-contract: ${problem}`);
    return 1;
  }
  console.log(`check-contract: ${folders.length} contract folder${folders.length === 1 ? '' : 's'} checked`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = reportContract(resolve(process.argv[2] ?? process.cwd()));
}
