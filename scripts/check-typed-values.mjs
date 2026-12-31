#!/usr/bin/env node
// Names every CSS field of a recipe whose value is typed by hand (atelier-engine/lib/typed-values.mjs).
//   node scripts/check-typed-values.mjs [--candidate <checkout>] [--words <file>] [--shapes <file>]
// check:catalog also gives --base and --git-root. The rule needs no base: a change of a list is for check:recipe-cards.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { options } from '../atelier-engine/lib/git-candidate.mjs';
import { typedValues } from '../atelier-engine/lib/typed-values.mjs';

try {
  const { candidate, words, shapes } = options(process.argv.slice(2), ['--base', '--candidate', '--git-root', '--words', '--shapes']);
  const recipes = path.join(candidate, 'recipes');
  // A candidate from before the cards has none. When the base has them, check:recipe-cards refuses their removal.
  if (!existsSync(recipes)) console.log('check:typed-values: there is no recipes folder here.');
  else {
    const problems = typedValues(recipes, {
      ...(words && { words: path.resolve(words) }),
      ...(shapes && { shapes: path.resolve(shapes) }),
    });
    for (const { file, line, message } of problems) console.error(`${file === 'token_catalog' ? file : `recipes/${file}`}${line ? `:${line}` : ''}: ${message}`);
    if (problems.length) {
      console.error(`${problems.length} typed values or faults. A CSS field holds one link, one shape or one word of its list.`);
      process.exitCode = 1;
    } else console.log('No value is typed by hand.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
