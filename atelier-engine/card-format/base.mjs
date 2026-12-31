// What may only change with the permission of the base, or only shrink against it: the rule files, our own words and the
// lists of allowed.yaml.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { allowancesFile } from '../lib/catalog-files.mjs';
import { candidateFiles, object, readCandidateJson, readTreeJson } from '../lib/git-candidate.mjs';
import { ALLOWED, ARIA_NAMES, CSS_NAMES, DEFAULTS, parseYaml, SCOPES, SHAPES, WHOLE_FILE, WORD_LIST, WORDS } from '../lib/recipe-data.mjs';

const readmeFile = 'recipes/README.md';
const wordsFile = `recipes/${WORDS}`;
const allowedFile = `recipes/${ALLOWED}`;
const ruleFiles = [readmeFile, `recipes/${ARIA_NAMES}`, `recipes/${CSS_NAMES}`, `recipes/${DEFAULTS}`,
  `recipes/${SCOPES}`, `recipes/${SHAPES}`, `recipes/${WORD_LIST}`];

const filled = (value) => typeof value === 'string' && value.trim();

export function parseAllowances(data, label) {
  const valid = Array.isArray(data) && data.every((entry) => {
    if (!object(entry) || !filled(entry.words) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) return false;
    const keys = Object.keys(entry).sort().join();
    if (keys === 'date,word,words') return Boolean(filled(entry.word));
    if (keys === 'component,date,words') return Boolean(filled(entry.component));
    return keys === 'date,file,sha256,words' && ruleFiles.includes(entry.file) && /^[0-9a-f]{64}$/.test(entry.sha256);
  });
  if (!valid) {
    throw new Error(`${label}: each entry needs "words" (what Daniel said), "date" (YYYY-MM-DD) and one of: "word" ` +
      `(a word of our own), "component" (the id of a new component), or "file" (${ruleFiles.join(', ')}) with "sha256" of the new file`);
  }
  return data;
}

// What a rule file says. The review mark in the README is Daniel's to write at any time.
const ruleText = (file, bytes) => {
  const text = bytes.toString('latin1');
  return file === readmeFile ? text.replace(/^\*\*Daniel reviewed:\*\*.*$/m, '') : text;
};

// The words that no published format has: their status starts with "ours".
const ownWords = ({ data }) => new Set(Object.entries(data?.words ?? {})
  .filter(([, about]) => /^\s*ours/i.test(about?.status)).map(([word]) => word));

// The lines that `others` does not have. The same line twice counts twice.
export function missing(lines, others) {
  const left = [...others];
  return lines.filter((line) => {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

// The lists of allowed.yaml that may only shrink, as one line for each entry. `lineAt` gives the line of an entry.
const allowances = (text) => {
  const { data, lineAt } = parseYaml(text);
  const entries = (name, line) => (Array.isArray(data?.[name]) ? data[name].map(line) : undefined);
  return {
    owed: entries('owed', (entry) => `${entry?.card} -> ${entry?.link}`),
    scopes: entries('scopes', (entry) => `${entry?.card} ${entry?.property} -> ${entry?.link}`),
    'written-by-hand': entries('written-by-hand', (entry) => `${entry?.card} ${entry?.line}`),
    lineAt,
  };
};

// What may only change with the base's permission, or only shrink against it.
export function checkAgainstBase({ context, tree, atBase }, errors) {
  const present = (file) => candidateFiles(context, file).length > 0;
  const isFile = (file) => present(file) && lstatSync(path.join(context.candidate, file)).isFile();
  const current = (file) => readFileSync(path.join(context.candidate, file));
  const old = (file) => execFileSync('git', ['-C', context.gitRoot, 'show', `${tree}:${file}`]);
  if (present(allowancesFile)) parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile);
  // Only the base allows a change, so that a change and its allowance cannot arrive together.
  const allowed = atBase.has(allowancesFile)
    ? parseAllowances(readTreeJson(allowancesFile, tree, context), `${allowancesFile} at base ${tree}`) : [];
  const ask = `Ask Daniel, then merge an entry in ${allowancesFile} first:`;

  for (const file of ruleFiles.filter((name) => atBase.has(name))) {
    if (!isFile(file)) {
      errors.push(`${file}: the rule file is missing; restore it`);
      continue;
    }
    const text = ruleText(file, current(file));
    if (text === ruleText(file, old(file))) continue;
    const sha256 = createHash('sha256').update(text, 'latin1').digest('hex');
    if (!allowed.some((entry) => entry.file === file && entry.sha256 === sha256)) {
      // The fingerprint is of the whole file, so no one line is the change.
      errors.push(`${file}:${WHOLE_FILE.line}: the rule file changed and the base does not allow it. ${ask} ` +
        `{"file": "${file}", "sha256": "${sha256}", "words": "...", "date": "YYYY-MM-DD"} (${WHOLE_FILE.near})`);
    }
  }

  if (atBase.has(wordsFile) && isFile(wordsFile)) {
    const before = ownWords(parseYaml(old(wordsFile).toString('utf8')));
    const now = parseYaml(current(wordsFile).toString('utf8'));
    for (const word of ownWords(now)) {
      if (!before.has(word) && !allowed.some((entry) => entry.word === word)) {
        errors.push(`${wordsFile}:${now.lineAt(['words', word])}: "${word}" is a word of our own, which needs Daniel's yes. ${ask} ` +
          `{"word": "${word}", "words": "...", "date": "YYYY-MM-DD"}`);
      }
    }
  }

  if (atBase.has(allowedFile) && isFile(allowedFile)) {
    const { lineAt: _, ...before } = allowances(old(allowedFile).toString('utf8'));
    const { lineAt, ...now } = allowances(current(allowedFile).toString('utf8'));
    for (const [list, entries] of Object.entries(now)) {
      // A list arrives once. From then on it stays, so that it cannot come back longer.
      if (!before[list]) continue;
      if (!entries) errors.push(`${allowedFile}:${WHOLE_FILE.line}: the list "${list}" is missing; restore it, empty when nothing is on it (${WHOLE_FILE.near})`);
      // The same entry twice has two lines: each one that is added takes the last line that is still free.
      let free = [...(entries ?? []).entries()];
      for (const entry of missing(entries ?? [], before[list]).reverse()) {
        const [index] = free.findLast(([, text]) => text === entry);
        free = free.filter(([at]) => at !== index);
        errors.push(`${allowedFile}:${lineAt([list, index])}: ${entry} was added to "${list}"; the list may only shrink`);
      }
    }
  }
}
