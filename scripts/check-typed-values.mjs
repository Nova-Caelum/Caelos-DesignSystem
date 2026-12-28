#!/usr/bin/env node
// Names every CSS field of a recipe whose value is typed by hand (atelier-engine/lib/typed-values.mjs).
//   node scripts/check-typed-values.mjs [--candidate <checkout>] [--words <file>] [--shapes <file>]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { typedValues } from '../atelier-engine/lib/typed-values.mjs';

try {
  const { values } = parseArgs({ options: { candidate: { type: 'string' }, words: { type: 'string' }, shapes: { type: 'string' } } });
  const candidate = path.resolve(values.candidate ?? fileURLToPath(new URL('..', import.meta.url)));
  const problems = typedValues(path.join(candidate, 'recipes'), {
    ...(values.words && { words: path.resolve(values.words) }),
    ...(values.shapes && { shapes: path.resolve(values.shapes) }),
  });
  for (const { file, line, message } of problems) console.error(`${file === 'token_catalog' ? file : `recipes/${file}`}${line ? `:${line}` : ''}: ${message}`);
  if (problems.length) {
    console.error(`${problems.length} typed values or faults. A CSS field holds one link, one shape or one word of its list.`);
    process.exitCode = 1;
  } else console.log('No value is typed by hand.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
