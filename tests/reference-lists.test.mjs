// The reference lists in recipes/: YAML, in one layout. A list in any other form is refused.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { LISTS, OLDER_LISTS } from '../atelier-engine/lib/recipe.mjs';

const { stringify } = createRequire(import.meta.url)('yaml');
const root = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(root, 'scripts/check-cards.mjs');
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
    remove: (name) => rmSync(file(name)),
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
  for (const name of LISTS.filter((list) => existsSync(path.join(root, 'recipes', list)))) {
    const repo = repository(t);
    const bare = withoutHeader(repo.read(name));
    repo.write(name, bare);
    refuses(repo, `recipes/${name}:1: `, 'does not start with a comment');
    repo.write(name, `# A list.\n\n${bare}`);
    refuses(repo, `recipes/${name}:1: `, 'does not say who can change the list');
    repo.write(name, `${HEADER}- one\n- two\n`);
    refuses(repo, `recipes/${name}:1: `, 'the entries are not under named headings');
  }
});

test('a new list in another file type is refused, and so is a YAML list that the format does not know', (t) => {
  const repo = repository(t);
  repo.write('colours.csv', 'name\nred\n');
  repo.write('units.txt', 'px\n');
  repo.write('fonts.yaml', `${HEADER}fonts: [Geist]\n`);
  repo.write('tones.yaml', `${HEADER}quiet: { strength: low }\n`);
  for (const name of ['colours.csv', 'units.txt']) refuses(repo, `recipes/${name}:1: `, 'a list is YAML too');
  for (const name of ['fonts.yaml', 'tones.yaml']) refuses(repo, `recipes/${name}:1: `, 'A new list needs its name in LISTS');
});

test('a file of looks that is empty, or that holds a line and no look, is named', (t) => {
  const repo = repository(t);
  for (const text of ['', '# Nothing yet.\n', 'ink-rest: 3\n']) {
    repo.write('layerStyles.yaml', text);
    refuses(repo, 'recipes/layerStyles.yaml:1: ', 'no id.');
  }
});

// Until the four older files are gone.
test('a word of our own that is on two rows of words.csv needs a yes, in each order of the rows', { skip: !existsSync(path.join(root, 'recipes/words.csv')) }, (t) => {
  const repo = repository(t);
  const before = repo.read('words.csv');
  for (const rows of [['ours: new', 'W3C'], ['W3C', 'ours: new']]) {
    repo.write('words.csv', `${before}${rows.map((status) => `zzword,part,x,${status}\n`).join('')}`);
    refuses(repo, 'recipes/words.csv:', '"zzword" is a word of our own');
  }
});

for (const [name, older] of [...OLDER_LISTS].filter(([, { file }]) => existsSync(path.join(root, 'recipes', file)))) {
  test(`${older.file} becomes ${name} with the same entries, and one of the two is there`, (t) => {
    const repo = repository(t);
    const data = older.read(repo.read(older.file));
    repo.write(name, HEADER + stringify(data));
    refuses(repo, `recipes/${older.file}:1: `, `the same list is in ${name}`);
    repo.remove(older.file);
    assert.deepEqual(repo.run().filter((line) => line.startsWith('recipes/')), []);
    repo.remove(name);
    refuses(repo, `recipes/${older.file}: `, 'this file of the format is missing');
  });
}

for (const name of ['aria-names.yaml', 'css-properties.yaml'].filter((list) => !existsSync(path.join(root, 'recipes', list)))) {
  test(`${name} with one entry more, one less or another order is refused`, (t) => {
    const older = OLDER_LISTS.get(name);
    for (const change of [(all) => [...all, 'zz'], (all) => all.slice(0, -1), (all) => [all[1], all[0], ...all.slice(2)]]) {
      const repo = repository(t);
      const data = older.read(repo.read(older.file));
      const [heading] = Object.keys(data);
      repo.write(name, HEADER + stringify({ ...data, [heading]: change(data[heading]) }));
      repo.remove(older.file);
      refuses(repo, `recipes/${name}:1: `, `the entries are not the same as in recipes/${older.file}`);
    }
  });
}
