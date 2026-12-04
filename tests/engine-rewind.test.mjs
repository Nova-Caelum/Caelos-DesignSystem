import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createEventWriter, finishedSteps, readEvents } from '../atelier-engine/lib/events.mjs';
import { runJob } from '../atelier-engine/lib/run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(repository, 'atelier-engine', 'cli.mjs');
const fixtureCommit = '1234567890abcdef1234567890abcdef12345678';

function event(kind, node = null, extra = {}) {
  return { kind, node, ...extra };
}

function makeJob(t, steps = ['integrate', 'generate', 'assemble', 'finish']) {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-engine-rewind-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const bin = path.join(folder, 'bin');
  mkdirSync(bin);
  const git = path.join(bin, 'git');
  writeFileSync(git, `#!/bin/sh
if [ "$1" = "rev-parse" ] && [ "$2" = "HEAD" ]; then
  printf '%s\\n' '${fixtureCommit}'
  exit 0
fi
exec /usr/bin/git "$@"
`);
  chmodSync(git, 0o755);
  writeFileSync(path.join(folder, 'job.json'), '{"chain":"rewind-fixture"}\n');
  writeFileSync(path.join(folder, 'chain.json'), `${JSON.stringify({
    chain: 'rewind-fixture',
    commit: fixtureCommit,
    steps: steps.map((step) => ({
      step,
      kind: ['integrate', 'assemble'].includes(step) ? 'model' : 'script',
      ...(['integrate', 'assemble'].includes(step)
        ? { instructions: 'instructions.md', schema: 'schema.json' }
        : { script: 'step.mjs' }),
      inputs: [],
      outputs: [`${step}.json`],
      check: 'npm run check:catalog',
    })),
  }, null, 2)}\n`);
  return folder;
}

function invokeRewind(folder, step) {
  return spawnSync(process.execPath, [cli, 'rewind', '--job', folder, '--to', step], {
    cwd: repository,
    encoding: 'utf8',
  });
}

test('finishedSteps forgets the rewind target and later steps but keeps earlier exits', () => {
  const events = [
    event('node.exit', 'craft'),
    event('node.exit', 'integrate'),
    event('node.exit', 'generate'),
    event('node.exit', 'assemble'),
    event('run.rewind', null, { step: 'integrate', steps: ['integrate', 'generate', 'assemble'] }),
  ];
  assert.deepEqual([...finishedSteps(events)], ['craft']);
});

test('finishedSteps counts a step that exits again after its rewind', () => {
  const events = [
    event('node.exit', 'integrate'),
    event('run.rewind', null, { step: 'integrate', steps: ['integrate', 'generate'] }),
    event('node.exit', 'integrate'),
  ];
  assert.deepEqual([...finishedSteps(events)], ['integrate']);
});

test('ae rewind refuses an unknown step by name and gives the fix', (t) => {
  const folder = makeJob(t);
  const result = invokeRewind(folder, 'missing-step');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing-step.*not in chain rewind-fixture/iu);
  assert.match(result.stderr, /choose.*named step/iu);
});

test('ae rewind refuses a target after the currently paused step', (t) => {
  const folder = makeJob(t);
  const writer = createEventWriter(folder, []);
  writer.emit('run.start');
  writer.emit('run.pause', null, { step: 'integrate', status: 'waiting' });
  const before = readFileSync(path.join(folder, 'events.jsonl'), 'utf8');
  const result = invokeRewind(folder, 'generate');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /paused at integrate.*before generate/iu);
  assert.match(result.stderr, /resume.*before rewinding/iu);
  assert.equal(readFileSync(path.join(folder, 'events.jsonl'), 'utf8'), before);
});

test('a fake-model run rewound to generate reruns generate and later steps only', (t) => {
  const folder = makeJob(t);
  const originalPath = process.env.PATH;
  process.env.PATH = `${path.join(folder, 'bin')}${path.delimiter}${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });
  const first = [];
  assert.equal(runJob(folder, {
    model: 'fixture-model',
    harnessCheck() {},
    catalogCheck() {},
    stepRunner({ row }) { first.push(row.step); },
  }).complete, true);
  assert.deepEqual(first, ['integrate', 'generate', 'assemble', 'finish']);

  const rewind = invokeRewind(folder, 'generate');
  assert.equal(rewind.status, 0, rewind.stderr);
  assert.deepEqual(JSON.parse(rewind.stdout), {
    step: 'generate',
    steps: ['generate', 'assemble', 'finish'],
  });

  const second = [];
  assert.equal(runJob(folder, {
    model: 'fixture-model',
    harnessCheck() {},
    catalogCheck() {},
    stepRunner({ row }) { second.push(row.step); },
  }).complete, true);
  assert.deepEqual(second, ['generate', 'assemble', 'finish']);
  assert.deepEqual([...finishedSteps(readEvents(folder))], ['integrate', 'generate', 'assemble', 'finish']);
});
