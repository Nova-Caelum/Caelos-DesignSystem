import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repository = fileURLToPath(new URL('..', import.meta.url));

function readJsonc(file) {
  const text = readFileSync(`${repository}/${file}`, 'utf8');
  // Drop whole-line comments only; no value in the file contains "//" at a line start.
  return JSON.parse(text.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n'));
}

const config = readJsonc('wrangler.jsonc');
const packageJson = readJsonc('package.json');

test('the host serves the folder the viewer build writes', () => {
  assert.equal(config.assets.directory, './viewer/dist');
});

test('the host builds the viewer before it publishes', () => {
  assert.equal(config.build?.command, 'npm run build:viewer');
  assert.ok(packageJson.scripts['build:viewer'], 'package.json must define build:viewer');
});

test('the host name and preview settings stay as the dashboard project expects', () => {
  assert.equal(config.name, 'caelos-designsystem');
  assert.equal(config.workers_dev, true);
  assert.equal(config.preview_urls, true);
  assert.deepEqual(config.previews, {});
});
