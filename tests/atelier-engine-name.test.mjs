import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runJob } from '../atelier-engine/lib/run.mjs';

test('package exposes the Atelier Engine commands', () => {
  const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.deepEqual(packageJson.bin, {
    ae: 'atelier-engine/cli.mjs',
    'atelier-engine': 'atelier-engine/cli.mjs',
  });
});

test('Atelier Engine CLI has a node shebang', () => {
  const cli = readFileSync('atelier-engine/cli.mjs', 'utf8');
  assert.ok(cli.startsWith('#!/usr/bin/env node'));
});

test('Atelier Engine CLI usage starts with ae', () => {
  const result = spawnSync(process.execPath, ['atelier-engine/cli.mjs'], { encoding: 'utf8' });
  assert.match(result.stderr, /^usage: ae\b/);
});

test('the retired engine folder has no tracked files', () => {
  const nodePathRoot = process.env.NODE_PATH
    ? path.dirname(process.env.NODE_PATH.split(path.delimiter)[0])
    : undefined;
  const result = spawnSync('git', ['ls-files', 'engine/'], {
    cwd: process.env.CAELOS_CATALOG_GIT_ROOT ?? nodePathRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
});

test('an old-style job snapshot still runs', (t) => {
  const jobFolder = mkdtempSync(path.join(tmpdir(), 'atelier-engine-old-snapshot-'));
  t.after(() => rmSync(jobFolder, { recursive: true, force: true }));
  for (const file of ['job.json', 'assemble.json', 'behaviours.json']) {
    cpSync(path.join('tests/fixtures/apply-wiring', file), path.join(jobFolder, file));
  }
  const chain = {
    chain: 'apply-try',
    commit: '0'.repeat(40),
    steps: [{
      step: 'count-handlers',
      kind: 'script',
      script: 'atelier-engine/steps/count-handlers.mjs'.replace('atelier-', ''),
      inputs: ['assemble.json', 'behaviours.json'],
      outputs: ['handler-count.json'],
      check: 'npm run check:catalog',
    }],
  };
  writeFileSync(path.join(jobFolder, 'chain.json'), `${JSON.stringify(chain, null, 2)}\n`);

  assert.deepEqual(runJob(jobFolder, { catalogCheck: () => {} }), {
    complete: true,
    resumed: false,
  });
  assert.equal(JSON.parse(readFileSync(path.join(jobFolder, 'handler-count.json'), 'utf8')).passed, true);
});
