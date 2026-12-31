// `ae lint-recipes`: runs the format check and the value check on the recipe cards and gives every finding of both in one
// list. With the id of a card it prints the findings of that card only; both checks still judge every card.
// The checks decide: the result comes from their exit codes.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { report, writeRecord } from './findings-record.mjs';
import { createContext, git, options } from './git-candidate.mjs';

const script = (name) => fileURLToPath(new URL(`../../scripts/${name}`, import.meta.url));
// `kind` is the name in the record. `closing` is the last line of a red check, which is not a fault.
const CHECKS = [
  { name: 'check:recipe-cards', kind: 'format', script: script('check-recipe-cards.mjs'), closing: /^The rules are in recipes\/README\.md\.$/ },
  { name: 'check:typed-values', kind: 'value', script: script('check-typed-values.mjs'), closing: /^\d+ typed values or faults\. / },
];
const shared = ['--base', '--candidate', '--git-root'];
const who = ['--agent', '--session'];
const usage = `usage: ae lint-recipes [<card id>] ${[...shared, ...who].map((flag) => `[${flag} <value>]`).join(' ')} | ae lint-recipes --report`;
// `file:line: message`. Only a file in recipes/ can have a space in its name.
const FINDING = /^(recipes\/[^:]+|[^\s:]+):(\d+): /;

const wrongUse = (message) => Object.assign(new Error(message), { exitCode: 2 });

function readArguments(all) {
  const names = [];
  const pairs = [];
  for (let index = 0; index < all.length; index += 1) {
    if (!all[index].startsWith('--')) { names.push(all[index]); continue; }
    const pair = all.slice(index, index + 2);
    index += 1;
    // An empty name of an agent or a session counts as not given, and `options` refuses an empty value.
    if (!(who.includes(pair[0]) && pair[1]?.trim() === '')) pairs.push(...pair);
  }
  if (names.length > 1) throw wrongUse(usage);
  let values;
  try {
    values = options(pairs, [...shared, ...who]);
  } catch (error) {
    throw wrongUse(error.message);
  }
  const given = { '--base': values.base, '--candidate': values.candidate, '--git-root': values.gitRoot };
  return { values, id: names[0], forward: shared.flatMap((flag) => (values.provided.has(flag) ? [flag, given[flag]] : [])) };
}

// Reads the names in the folder: on a Mac, existsSync also finds a card by a name in other letters.
function cardFile(id, candidate) {
  const folder = path.join(candidate, 'recipes');
  if (!existsSync(folder) || !readdirSync(folder).includes(`${id}.yaml`)) {
    throw new Error(`lint-recipes: there is no card ${id}: ${path.join(folder, `${id}.yaml`)} is not there. Give the id of a card, or no name for every card.`);
  }
  return `recipes/${id}.yaml`;
}

// Why a check is red, or undefined when it passed.
function failure({ error, signal, status }) {
  if (error) return `cannot start: ${error.message}`;
  if (signal) return `stopped by ${signal}`;
  return status === 0 ? undefined : `exit code ${status}`;
}

function runCheck(check, args) {
  // No limit: a card with a thousand faults must not stop the check.
  const result = spawnSync(process.execPath, [check.script, ...args], {
    encoding: 'utf8', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const reason = failure(result);
  // A process that cannot start has no stderr.
  const lines = result.stderr ? result.stderr.replace(/\n$/, '').split('\n') : [];
  const findings = lines.flatMap((text) => {
    const match = FINDING.exec(text);
    return match ? [{ text, file: match[1], line: Number(match[2]), kind: check.kind }] : [];
  });
  const rest = reason ? lines.filter((text) => !FINDING.test(text)) : [];
  return { name: check.name, reason, findings, rest, other: rest.filter((text) => !check.closing.test(text)).length };
}

function headOf(values) {
  try {
    return git(createContext(values), ['rev-parse', 'HEAD']).trim();
  } catch {
    return 'unknown';
  }
}

function countByFile(findings) {
  const files = new Map();
  for (const { file, kind } of findings) {
    if (!files.has(file)) files.set(file, { format: 0, value: 0 });
    files.get(file)[kind] += 1;
  }
  return Object.fromEntries(files);
}

// Prints the result and gives the exit code.
export function lintRecipes(args) {
  if (args.length === 1 && args[0] === '--report') {
    console.log(report());
    return 0;
  }
  const { values, id, forward } = readArguments(args);
  const card = id !== undefined && cardFile(id, values.candidate);
  const results = CHECKS.map((check) => runCheck(check, forward));
  const findings = results.flatMap((result) => result.findings)
    .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  const other = results.reduce((sum, result) => sum + result.other, 0);
  const files = countByFile(findings);
  const red = results.filter(({ reason }) => reason);
  // A caller that shows only stderr still shows everything of a red run.
  const say = red.length ? console.error : console.log;
  const shown = card ? findings.filter(({ file }) => file === card) : findings;
  for (const text of [...shown.map((finding) => finding.text), ...results.flatMap(({ rest }) => rest)]) say(text);
  try {
    writeRecord({
      time: new Date().toISOString(),
      agent: values.agent || process.env.NC_AGENT?.trim() || 'unknown',
      session: values.session || process.env.CLAUDE_CODE_SESSION_ID?.trim() || 'unknown',
      commit: headOf(values),
      total: findings.length,
      other,
      files,
    });
  } catch (error) {
    console.error(`lint-recipes: the findings record could not be written, and the result stays the same: ${error.message}`);
  }
  const counts = `lint-recipes: findings: ${findings.length}, files with a finding: ${Object.keys(files).length}, other error lines: ${other}.${
    card ? ` In other files than ${card}: ${findings.length - shown.length}; the command without a name shows them.` : ''}`;
  say(red.length
    ? `${counts} FAILED: ${red.map(({ name, reason }) => `${name} (${reason})`).join(', ')}.`
    : `${counts} Both card checks passed. This is no proof for a card: npm run check:catalog is the judge.`);
  return red.length ? 1 : 0;
}
