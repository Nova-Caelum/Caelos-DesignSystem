import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const library = new URL('../atelier-engine/lib/git-candidate.mjs', import.meta.url);
const moved = [
  'baseTree', 'createContext', 'guardBaseNone', 'object', 'options', 'readCandidateJson', 'readTreeJson', 'treeFiles',
];

test('the shared git and candidate library imports nothing from scripts/', () => {
  const source = readFileSync(library, 'utf8');
  assert.doesNotMatch(source, /(?:\bfrom|\bimport)\s*\(?\s*['"][^'"]*scripts\//);
});

test('check-recipes.mjs re-exports the library functions, not copies', async () => {
  const shared = await import(library.href);
  const checker = await import('../scripts/check-recipes.mjs');
  for (const name of moved) {
    assert.equal(typeof shared[name], 'function', name);
    assert.equal(checker[name], shared[name], name);
  }
});
