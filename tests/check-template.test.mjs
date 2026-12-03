import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkTemplate } from '../scripts/check-template.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(root, 'tests/fixtures/check-template');
const sample = path.join(fixtures, 'sample.json');
const checker = path.join(root, 'scripts/check-template.mjs');

test('a conforming template passes every check', async () => {
  assert.deepEqual(await checkTemplate(path.join(fixtures, 'good.mjs'), sample), []);
  const result = spawnSync(process.execPath, [checker, path.join(fixtures, 'good.mjs'), '--sample', sample], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^PASS /u);
});

test('a visual template may render a passive span without an ARIA role', async () => {
  assert.deepEqual(await checkTemplate(path.join(fixtures, 'visual.mjs'), sample), []);
});

test('a computed requiredFields declaration fails check 1', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-1-computed-required-fields.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 1));
  assert.match(failures.map(({ message, fix }) => `${message}\n${fix}`).join('\n'), /array of string literals/u);
});

test('a requiredFields value that differs after import fails check 1', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-1-mutated-required-fields.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 1));
  assert.match(failures.map(({ message, fix }) => `${message}\n${fix}`).join('\n'), /differs.*unchanged/su);
});

for (const [number, fixture, expected] of [
  [1, 'bad-1-exports.mjs', ['requiredFields', 'validate']],
  [2, 'bad-2-contract.mjs', ['abstract', 'roleAt', 'layers', 'not-a-state', 'parts']],
  [3, 'bad-3-sample.mjs', ['missingField', 'fixture validator rejected']],
  [4, 'bad-4-role.mjs', ['role-bearing element']],
  [5, 'bad-5-focus.mjs', ['outline: none']],
  [6, 'bad-6-css.mjs', ['var\\(--…\\)']],
]) {
  test(`check ${number} reports its failure and fix`, async () => {
    const failures = await checkTemplate(path.join(fixtures, fixture), sample);
    assert.ok(failures.length > 0);
    assert.ok(failures.every((failure) => failure.check === number));
    assert.ok(failures.every((failure) => typeof failure.fix === 'string' && failure.fix.length > 0));
    const output = failures.map((failure) => `${failure.message}\n${failure.fix}`).join('\n');
    for (const text of expected) assert.match(output, new RegExp(text, 'u'));
  });
}

test('the CLI prints every failure with a fix and exits non-zero', () => {
  const result = spawnSync(process.execPath, [checker, path.join(fixtures, 'bad-2-contract.mjs'), '--sample', sample], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.equal((result.stderr.match(/^FAIL check 2:/gmu) ?? []).length, 5);
  assert.equal((result.stderr.match(/^Fix:/gmu) ?? []).length, 5);
});

test('an inner role that the sample does not render fails check 4', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-4-inner-role.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 4));
  assert.match(failures.map(({ message }) => message).join('\n'), /innerRoles.*tab/u);
});

test('a template claiming an open content slot must render an extra child in a layer', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-4-content-slot.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 4));
  assert.match(failures.map(({ message }) => message).join('\n'), /contentSlot.*extra child/u);
});

test('a content property rendered in a layer satisfies an open content slot', async () => {
  assert.deepEqual(await checkTemplate(path.join(fixtures, 'good-property-content-slot.mjs'), sample), []);
});

test('a non-content property rendered in a layer does not satisfy an open content slot', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-4-property-label-slot.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 4));
  assert.match(failures.map(({ message }) => message).join('\n'), /contentSlot.*extra child/u);
});

test('an img template without an open content slot or svg is refused with a fix', async () => {
  const failures = await checkTemplate(path.join(fixtures, 'bad-4-empty-img.mjs'), sample);
  assert.ok(failures.length > 0);
  assert.ok(failures.every((failure) => failure.check === 4));
  const output = failures.map(({ message, fix }) => `${message}\n${fix}`).join('\n');
  assert.match(output, /img.*open content slot.*<svg>/su);
  assert.match(output, /children.*data-layer.*<svg>/su);
});
