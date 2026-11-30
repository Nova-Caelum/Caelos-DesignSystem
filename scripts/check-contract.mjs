import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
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

// typescript is the checker's only parser. Loaded when first needed so that a checker without it
// fails with a message instead of passing.
const require = createRequire(import.meta.url);
function loadTypescript() {
  try {
    return require('typescript');
  } catch (error) {
    throw new CannotCheck(`cannot load typescript (${error.code ?? error.message}); run npm ci in the design-system checkout so its development dependencies are installed, then run the check again`);
  }
}

class CannotCheck extends Error {}

const parse = (ts, file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

// The calls are the members of every `interface Calls` declaration in types.ts (declarations merge),
// read from the syntax tree. A form the check cannot read is refused, never skipped.
function callNames(ts, file, label) {
  const calls = [];
  let declarations = 0;
  for (const statement of parse(ts, file).statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== 'Calls') continue;
    declarations++;
    if (statement.heritageClauses?.length) {
      return { error: `${label}/types.ts: interface Calls has an extends clause, which the check cannot follow; list every call in Calls itself` };
    }
    for (const member of statement.members) {
      const named = (ts.isMethodSignature(member) || ts.isPropertySignature(member))
        && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name));
      if (!named) {
        return { error: `${label}/types.ts: interface Calls has a member the check cannot name (${ts.SyntaxKind[member.kind]}); write each call as a method with a plain name` };
      }
      calls.push(member.name.text);
    }
  }
  if (!declarations) return { error: `${label}/types.ts: no \`interface Calls\` found; export the calls as \`interface Calls\`` };
  if (!calls.length) return { error: `${label}/types.ts: interface Calls has no calls` };
  return { calls: [...new Set(calls)] };
}

// What the manifest imports, from its import declarations. A mention in a comment does not count.
function manifestImports(ts, file) {
  return parse(ts, file).statements
    .filter((statement) => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier))
    .map((statement) => statement.moduleSpecifier.text);
}

function checkFolder(ts, folder, root) {
  const label = relative(root, folder) || folder;
  const problems = [];
  const types = join(folder, 'types.ts');
  const answers = join(folder, 'answers');
  if (!existsSync(types)) problems.push(`${label}: cannot read ${label}/types.ts; every contract folder needs it`);
  if (!existsSync(answers) || !statSync(answers).isDirectory()) {
    problems.push(`${label}: cannot read ${label}/answers; every contract folder needs it`);
  }
  if (problems.length) return problems;
  const read = callNames(ts, types, label);
  if (read.error) return [read.error];
  const manifest = join(folder, 'answers.ts');
  const imports = existsSync(manifest) ? manifestImports(ts, manifest) : null;
  if (imports === null) problems.push(`${label}: ${label}/answers.ts is missing; it imports every answer file`);
  else {
    for (const kitFile of ['recorded', 'index']) {
      if (imports.some((specifier) => new RegExp(`^\\./${kitFile}(\\.ts)?$`).test(specifier))) {
        problems.push(`${label}: answers.ts must not import ${kitFile}.ts; it has to type-check before the kit is copied in`);
      }
    }
  }
  for (const call of read.calls) {
    for (const kase of cases) {
      const file = `${call}.${kase}.json`;
      if (!existsSync(join(answers, file))) {
        problems.push(`${label}: call ${call} is missing its ${kase} answer (answers/${file})`);
      } else if (imports !== null && !imports.includes(`./answers/${file}`)) {
        problems.push(`${label}: answers.ts does not import answers/${file} (call ${call}, ${kase} case)`);
      }
    }
  }
  return problems;
}

export function checkContract(root) {
  const folders = contractFolders(root);
  if (!folders.length) return { folders, problems: [] };
  const ts = loadTypescript();
  return { folders, problems: folders.flatMap((folder) => checkFolder(ts, folder, root)) };
}

// Prints the result and returns the exit status.
export function reportContract(root) {
  let result;
  try {
    result = checkContract(root);
  } catch (error) {
    if (!(error instanceof CannotCheck)) throw error;
    console.error(`check-contract: ${error.message}`);
    return 2;
  }
  const { folders, problems } = result;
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

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = reportContract(resolve(process.argv[2] ?? process.cwd()));
}
