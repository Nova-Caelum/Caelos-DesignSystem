import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(repository, 'atelier-engine', 'cli.mjs');
const fixtureCommit = '1234567890abcdef1234567890abcdef12345678';

function defaultSteps() {
  return [
    {
      step: 'prepare',
      kind: 'model',
      instructions: 'atelier-engine/contracts/craft.instructions.md',
      schema: 'atelier-engine/contracts/craft.schema.json',
      inputs: ['job.json'],
      outputs: ['prepare.json'],
      check: 'npm run check:catalog',
    },
    {
      step: 'convert',
      kind: 'script',
      script: 'tests/fixtures/atelier-engine/step.mjs',
      inputs: ['prepare.json'],
      outputs: ['convert.json'],
      check: 'npm run check:catalog',
    },
  ];
}

function setup(t, steps = defaultSteps()) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'caelos-engine-replay-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source job');
  const job = path.join(temporary, 'replay job');
  const bin = path.join(temporary, 'bin');
  mkdirSync(source);
  mkdirSync(job);
  mkdirSync(bin);

  const chain = {
    chain: 'replay-fixture',
    commit: fixtureCommit,
    steps,
  };
  const chainBytes = `${JSON.stringify(chain, null, 2)}\n`;
  writeFileSync(path.join(source, 'chain.json'), chainBytes);
  writeFileSync(path.join(job, 'chain.json'), chainBytes);
  writeFileSync(path.join(job, 'job.json'), '{"chain":"replay-fixture","inputs":{}}\n');

  const catalog = path.join(bin, 'npm');
  writeFileSync(catalog, '#!/bin/sh\nexit 0\n');
  chmodSync(catalog, 0o755);
  const codexMarker = path.join(temporary, 'codex-was-called');
  const codex = path.join(bin, 'codex-must-not-run');
  writeFileSync(codex, `#!/bin/sh\nprintf called > ${JSON.stringify(codexMarker)}\nexit 91\n`);
  chmodSync(codex, 0o755);

  return { bin, codex, codexMarker, job, source };
}

function invoke(context) {
  return spawnSync(process.execPath, [
    cli, 'run', '--job', context.job, '--model', `replay:${context.source}`,
  ], {
    cwd: repository,
    encoding: 'utf8',
    env: {
      ...process.env,
      CAELOS_CODEX_COMMAND: context.codex,
      PATH: `${context.bin}${path.delimiter}${process.env.PATH}`,
    },
  });
}

test('replay completes a model-to-script chain without Codex and copies model output byte-for-byte', (t) => {
  const context = setup(t);
  const sourceBytes = '{\n  "value": "replayed"\n}\n';
  writeFileSync(path.join(context.source, 'prepare.json'), sourceBytes);

  const result = invoke(context);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(context.codexMarker), false, 'Codex command must never run during replay');
  assert.equal(readFileSync(path.join(context.job, 'prepare.json'), 'utf8'), sourceBytes);
  assert.deepEqual(JSON.parse(readFileSync(path.join(context.job, 'convert.json'), 'utf8')), {
    value: 'REPLAYED',
  });
  const records = readFileSync(path.join(context.job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  const enter = records.find(({ kind, node }) => kind === 'node.enter' && node === 'prepare');
  assert.equal(enter.model, `replay:${context.source}`);
  assert.equal(enter.model_source, 'replay');
});

test('replay gives copied model output this job\'s id where the source job\'s id was a whole value, and changes nothing else', (t) => {
  const context = setup(t, [defaultSteps()[0]]);
  writeFileSync(path.join(context.source, 'job.json'), '{"id":"source-job","chain":"replay-fixture","inputs":{}}\n');
  writeFileSync(path.join(context.job, 'job.json'), '{"id":"replay-job","chain":"replay-fixture","inputs":{}}\n');
  const sourceBytes = '{\n  "jobId": "source-job",\n  "note": "source-job wrote this",\n  "drafts": [{ "draftedBy":"source-job" }]\n}\n';
  writeFileSync(path.join(context.source, 'prepare.json'), sourceBytes);

  const result = invoke(context);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    readFileSync(path.join(context.job, 'prepare.json'), 'utf8'),
    '{\n  "jobId": "replay-job",\n  "note": "source-job wrote this",\n  "drafts": [{ "draftedBy":"replay-job" }]\n}\n',
  );
  const records = readFileSync(path.join(context.job, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  const exit = records.find(({ kind, node }) => kind === 'node.exit' && node === 'prepare');
  assert.equal(exit.replay_job_id_rewrites, 2);
});

test('replay refuses a missing source output with the step, source folder, and output name', (t) => {
  const context = setup(t);

  const result = invoke(context);

  assert.notEqual(result.status, 0);
  assert.match(
    result.stderr,
    new RegExp(`step prepare: source job ${context.source.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')} has no prepare\\.json; run that step with a real model or pick another source`, 'u'),
  );
  assert.equal(existsSync(context.codexMarker), false, 'Codex command must never run during replay');
});

const KEY = JSON.stringify(['new', 'mobile', 'notice']);

function kindGateSteps() {
  return [
    {
      step: 'match-components',
      kind: 'model',
      instructions: 'atelier-engine/contracts/craft.instructions.md',
      schema: 'atelier-engine/contracts/craft.schema.json',
      inputs: ['job.json'],
      outputs: ['card-needs.json'],
      check: 'npm run check:catalog',
    },
    {
      step: 'kind-gate',
      kind: 'script',
      script: 'atelier-engine/steps/kind-gate.mjs',
      inputs: ['job.json', 'card-needs.json'],
      outputs: ['card-decisions.json', 'kind-confirm.md', 'kind-confirm.json'],
      check: 'npm run check:catalog',
    },
  ];
}

const answers = (answer) => `${JSON.stringify({ step: 'kind-gate', answers: { [KEY]: { answer, at: new Date(0).toISOString() } } }, null, 2)}\n`;

function writeKindSource(context) {
  const { job, source } = context;
  writeFileSync(path.join(job, 'job.json'), '{"id":"replay-job","chain":"replay-fixture","platform":"mobile"}\n');
  writeFileSync(path.join(source, 'job.json'), '{"id":"source-job","chain":"replay-fixture","platform":"mobile"}\n');
  writeFileSync(path.join(source, 'card-needs.json'), `${JSON.stringify({
    jobId: 'source-job', platform: 'mobile',
    rows: [{ id: 'none', name: 'notice', platform: 'mobile', status: 'new', needs: ['notice'], inside: [], near: [] }],
  }, null, 2)}\n`);
  const confirmation = answers('new:patterns.shared.source-notice');
  writeFileSync(path.join(source, 'kind-confirm.json'), confirmation);
  return confirmation;
}
const decided = (context) => JSON.parse(readFileSync(path.join(context.job, 'card-decisions.json'), 'utf8'));

test('replay carries the answers of the source job byte for byte, and the pause does not come', (t) => {
  const context = setup(t, kindGateSteps());
  const sourceConfirmation = writeKindSource(context);

  const result = invoke(context);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path.join(context.job, 'kind-confirm.json'), 'utf8'), sourceConfirmation);
  assert.equal(decided(context).jobId, 'replay-job');
  assert.deepEqual(decided(context).rows.map(({ id, needs, status }) => ({ id, needs, status })),
    [{ id: 'patterns.shared.source-notice', needs: ['notice'], status: 'no-card' }]);
  assert.equal(
    readFileSync(path.join(context.job, 'events.jsonl'), 'utf8').includes('"kind":"run.pause"'),
    false,
  );
});

test('replay keeps the job\'s own answers instead of replacing them', (t) => {
  const context = setup(t, kindGateSteps());
  writeKindSource(context);
  const ownConfirmation = answers('new:patterns.shared.local-notice');
  writeFileSync(path.join(context.job, 'kind-confirm.json'), ownConfirmation);

  const result = invoke(context);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(path.join(context.job, 'kind-confirm.json'), 'utf8'), ownConfirmation);
  assert.deepEqual(decided(context).rows.map(({ id }) => id), ['patterns.shared.local-notice']);
});
