import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const button = 'controls.shared.button';
const edit = (file, change) => {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  change(data);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};

// The older route (templates/) builds an entry that has a kind. No entry of the real catalog has one since Button and
// icon got their cards, so a test of that route gives its own copy of the repository the Button as it was before.
export function giveOlderButton(repository) {
  edit(path.join(repository, 'token_catalog/02-controls.tokens.json'),
    ({ controls }) => { controls.shared.button.$extensions['app.caelos'].kind = 'button'; });
  edit(path.join(repository, 'token_catalog/older-recipes.json'), ({ entries }) => {
    entries[button].fields = [...entries[button].fields, 'kind'].sort();
    entries[button].card = 'this test needs the older Button beside its card';
  });
}

// The same, with everything built from it. The copy needs its node_modules first.
export function buildOlderButton(repository) {
  giveOlderButton(repository);
  const built = spawnSync('npm', ['run', 'build:all'], { cwd: repository, encoding: 'utf8' });
  assert.equal(built.status, 0, `${built.stdout}${built.stderr}`);
}
