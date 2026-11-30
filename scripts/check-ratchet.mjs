import path from 'node:path';
import { readFileSync } from 'node:fs';
import {
  baseTree, createContext, exceptionNames, exceptionsFile, guardBaseNone, object, options,
  readCandidateJson, readTreeJson, treeFiles, validateCandidateRuleData,
} from './check-recipes.mjs';

function baselineCounts(data, label) {
  if (!object(data)) throw new Error(`${label}: expected counts by file and rule; fix the baseline format`);
  for (const [file, counts] of Object.entries(data)) {
    if (!file.trim() || !object(counts) || Object.keys(counts).length === 0) {
      throw new Error(`${label}: expected rule counts for ${file}; fix the baseline entry`);
    }
    for (const [rule, count] of Object.entries(counts)) {
      if (!rule.trim() || !Number.isSafeInteger(count) || count < 0) {
        throw new Error(`${label}: invalid count for ${file} (${rule}); use a nonnegative integer`);
      }
    }
  }
  return data;
}

function candidateRelative(file, context) {
  const absolute = path.resolve(context.candidate, file);
  const relative = path.relative(context.candidate, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${file}: baseline must be inside the candidate; pass the path to the tracked baseline`);
  }
  return relative.split(path.sep).join('/');
}

const countRose = (prior, count) => `count rose from ${prior} to ${count}; ` +
  'fix the new gate errors and restore or lower the count';
const actualAboveBaseline = (prior, count) => `actual count rose from ${prior} to ${count} above the baseline; ` +
  'fix the new gate errors; the baseline may only shrink';

function compareCounts(current, previous, relative, errors, describe = countRose) {
  for (const [fileName, counts] of Object.entries(current)) {
    for (const [rule, count] of Object.entries(counts)) {
      const prior = previous[fileName]?.[rule] ?? 0;
      if (count > prior) {
        const message = `${relative}: ${fileName} (${rule}) ${describe(prior, count)}`;
        if (!errors.includes(message)) errors.push(message);
      }
    }
  }
}

function compareExact(baseline, actual, relative, errors) {
  const files = new Set([...Object.keys(baseline), ...Object.keys(actual)]);
  for (const fileName of files) {
    const rules = new Set([
      ...Object.keys(baseline[fileName] ?? {}),
      ...Object.keys(actual[fileName] ?? {}),
    ]);
    for (const rule of rules) {
      const expected = baseline[fileName]?.[rule] ?? 0;
      const found = actual[fileName]?.[rule] ?? 0;
      if (expected !== found) {
        errors.push(
          `${relative}: ${fileName} (${rule}) first baseline must equal actual findings; baseline ${expected} to actual ${found}`,
        );
      }
    }
  }
}

function checkBaseline(file, tree, errors, context, actual) {
  const relative = candidateRelative(file, context);
  const current = baselineCounts(readCandidateJson(relative, context), relative);
  let actualData;
  if (actual) {
    const actualRelative = actual === '-' ? '<stdin>' : candidateRelative(actual, context);
    try {
      actualData = actual === '-' ? JSON.parse(readFileSync(0, 'utf8')) : readCandidateJson(actualRelative, context);
    } catch (error) {
      if (actual !== '-' || error.message.includes('supply a readable JSON file')) throw error;
      throw new Error('<stdin>: invalid JSON; supply per-file rule counts');
    }
    actualData = baselineCounts(actualData, actualRelative);
  }
  if (!tree || !treeFiles(tree, relative, context).has(relative)) {
    if (tree && !actualData) {
      throw new Error(`${relative} at base ${tree}: baseline is missing; compare actual findings for the first write`);
    }
    // First write: with no baseline at the base, the baseline must equal the actual findings.
    if (actualData) compareExact(current, actualData, relative, errors);
    return;
  }
  const previous = baselineCounts(readTreeJson(relative, tree, context), `${relative} at base ${tree}`);
  compareCounts(current, previous, relative, errors);
  if (actualData) compareCounts(actualData, current, relative, errors, actualAboveBaseline);
}

try {
  const values = options(process.argv.slice(2), ['--actual', '--base', '--baseline', '--candidate', '--git-root', '--mode']);
  const mode = values.mode ?? 'full';
  if (!['full', 'baseline'].includes(mode)) throw new Error('--mode must be full or baseline');
  if (mode === 'baseline' && !values.baseline) throw new Error('--mode baseline requires --baseline <file>');
  if (values.actual && mode !== 'baseline') throw new Error('--actual requires --mode baseline');
  guardBaseNone(values);
  const context = createContext(values);
  const tree = values.base !== 'none' ? baseTree(values.base, context) : undefined;
  const errors = [];
  if (!tree && !values.actual) console.log('no base given: ratchet comparison skipped');

  if (mode === 'full') {
    validateCandidateRuleData(context, tree);
    const current = exceptionNames(readCandidateJson(exceptionsFile, context), exceptionsFile);
    if (tree) {
      const previous = exceptionNames(readTreeJson(exceptionsFile, tree, context), `${exceptionsFile} at base ${tree}`);
      for (const name of current) {
        if (!previous.has(name)) {
          errors.push(`${exceptionsFile}: ${name} was added; remove the exception and move its paint to tier 1 or 2`);
        }
      }
    }
  }
  if (values.baseline) checkBaseline(values.baseline, tree, errors, context, values.actual);
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Shrink-only catalog ratchet passed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
