// The reference lists in recipes/: YAML, in one layout. A list in any other form is refused.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LISTS } from '../atelier-engine/lib/recipe-data.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-recipe-cards.mjs');
const HEADER = '# For a test. Daniel changes this list.\n';

function repository(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'reference-lists-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog']) cpSync(path.join(root, folder), path.join(cwd, folder), { recursive: true });
  const file = (name) => path.join(cwd, 'recipes', name);
  const git = (...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return {
    file,
    read: (name) => readFileSync(file(name), 'utf8'),
    write: (name, text) => writeFileSync(file(name), text),
    run: () => {
      const result = spawnSync(process.execPath, [checker, '--candidate', cwd, '--git-root', cwd, '--base', 'HEAD'], { encoding: 'utf8' });
      return `${result.stdout}${result.stderr}`.split('\n');
    },
  };
}
const refuses = (repo, start, text) => {
  const output = repo.run();
  assert.ok(output.some((line) => line.startsWith(start) && line.includes(text)), `no line "${start} ... ${text}":\n${output.join('\n')}`);
};
const withoutHeader = (text) => text.replace(/^(?:#.*\n|\n)+/, '');

test('each YAML list needs the comment at the top, the name of who can change it, and headings', (t) => {
  for (const name of LISTS) {
    const repo = repository(t);
    const bare = withoutHeader(repo.read(name));
    repo.write(name, bare);
    refuses(repo, `recipes/${name}:1: `, 'does not start with a comment');
    repo.write(name, `# A list.\n\n${bare}`);
    refuses(repo, `recipes/${name}:1: `, 'does not say who can change it');
    repo.write(name, `${HEADER}- one\n- two\n`);
    refuses(repo, `recipes/${name}:1: `, 'under named headings');
  }
});

test('a new list in another file type is refused, and so is a YAML list that the format does not know', (t) => {
  const repo = repository(t);
  repo.write('colours.csv', 'name\nred\n');
  repo.write('units.txt', 'px\n');
  repo.write('fonts.yaml', `${HEADER}fonts: [Geist]\n`);
  repo.write('tones.yaml', `${HEADER}quiet: { strength: low }\n`);
  for (const name of ['colours.csv', 'units.txt']) refuses(repo, `recipes/${name}:1: `, 'it is not part of the recipe format');
  for (const name of ['fonts.yaml', 'tones.yaml']) refuses(repo, `recipes/${name}:1: `, 'This file is no card, no shared piece and no list.');
});

test('a file of looks that is empty, or that holds a line and no look, is named', (t) => {
  const repo = repository(t);
  for (const text of ['', '# Nothing yet.\n', 'ink-rest: 3\n']) {
    repo.write('layerStyles.yaml', text);
    refuses(repo, 'recipes/layerStyles.yaml:', text.startsWith('ink') ? 'another kind belongs here.' : 'This file is no card, no shared piece and no list.');
  }
});

test('a word says where it is used, its source and its status, so that a word of our own is always seen', (t) => {
  const repo = repository(t);
  const before = repo.read('words.yaml');
  const line = before.split('\n').length;
  for (const about of ['"ours: new"', '[part, x, "ours: new"]', '{ where: part, source: x, Status: "ours: new" }', '{ where: part, source: x }',
    '{ where: part, source: x, status: [ours] }', '{ where: part, source: x, status: "" }', '{ where: part, source: x, status: standard, note: ours }',
    '{ where: part, source: x, status: our own }', '']) {
    repo.write('words.yaml', `${before}  zzword: ${about}\n`);
    refuses(repo, `recipes/words.yaml:${line}: `, 'zzword');
  }
});

test('recipes/README.md names the lists that the code knows, and no other', () => {
  const line = readFileSync(path.join(root, 'recipes/README.md'), 'utf8').split('\n').find((text) => text.startsWith('- The lists are '));
  const [names] = line.split('. All of them must be there.');
  assert.deepEqual([...names.matchAll(/`([^`]+)`/g)].map(([, name]) => name).sort(), [...LISTS].sort());
  assert.deepEqual(LISTS.filter((name) => !existsSync(path.join(root, 'recipes', name))), []);
});
