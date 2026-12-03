import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../engine/lib/clean-run.mjs';
import { observe } from '../engine/steps/observe.mjs';
import { serveStatic } from '../scripts/behaviour-check/run-behaviours.mjs';

const execFileAsync = promisify(execFile);
const repository = fileURLToPath(new URL('..', import.meta.url));
const fixture = path.join(repository, 'tests', 'fixtures', 'observe');
const observeStep = path.join(repository, 'engine', 'steps', 'observe.mjs');
const observedSchema = path.join(repository, 'engine', 'contracts', 'observed.schema.json');
const pageStates = [
  { name: 'rest', before: [] },
  {
    name: 'draft',
    before: [{ fill: { role: 'textbox', name: 'Message' }, value: 'hello' }],
  },
];
const styleProperties = [
  'background-color',
  'color',
  'border-top-color',
  'border-top-width',
  'border-top-left-radius',
  'width',
  'height',
  'padding-top',
  'padding-left',
  'font-size',
  'font-weight',
  'line-height',
  'opacity',
];

function need(id, observedAs) {
  return {
    id,
    what: `Fixture need ${id}`,
    purpose: `Observe ${id}`,
    role: observedAs?.role ?? 'visual',
    states: [],
    parts: [],
    ...(observedAs ? { observedAs } : {}),
    triggers: ['none'],
  };
}

function wireframe(needs) {
  return {
    container: 'plain',
    arrangement: [{ region: 'main', needs: needs.map(({ id }) => id) }],
    needs,
  };
}

async function withFixture(run) {
  const server = await serveStatic(fixture);
  try {
    return await run(server.url);
  } finally {
    await server.close();
  }
}

test('observe records computed styles, disabled state, and state-specific accessible names', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([
        need('composer-action', { role: 'button', name: 'Compose' }),
        need('start-action', { role: 'button', name: 'Start' }),
        need('send-action', { role: 'button', name: 'Send' }),
        need('semantic-only'),
      ]),
      pageStates,
    });

    assert.equal(observe.length, 1, 'observe must accept one object argument');
    assert.deepEqual(result.pageStates, ['rest', 'draft']);
    assert.equal(result.needs['composer-action'].found, true);
    assert.equal(result.needs['composer-action'].states.rest.disabled, true);
    assert.equal(result.needs['composer-action'].states.draft.disabled, false);
    assert.equal(
      result.needs['composer-action'].states.rest.style['background-color'],
      'rgb(37, 37, 46)',
    );
    assert.equal(
      result.needs['composer-action'].states.draft.style['background-color'],
      'rgb(103, 139, 236)',
    );
    assert.deepEqual(Object.keys(result.needs['composer-action'].states.rest.style), styleProperties);
    assert.deepEqual(result.needs['composer-action'].states.rest.box, [34, 34]);
    assert.equal(result.needs['composer-action'].states.rest.text, 'Compose');
    assert.equal(result.needs['composer-action'].states.rest.visible, true);

    assert.equal(result.needs['start-action'].states.rest.text, 'Mode');
    assert.deepEqual(result.needs['start-action'].states.draft, { present: false });
    assert.deepEqual(result.needs['send-action'].states.rest, { present: false });
    assert.equal(result.needs['send-action'].states.draft.text, 'Mode');
    assert.deepEqual(result.needs['semantic-only'], { found: false, reason: 'no observedAs' });
  });
});

test('observe refuses a locator missing from every state and names the next step', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('missing-action', { role: 'button', name: 'Missing' })]),
        pageStates,
      }),
      (error) => error.message.includes('missing-action')
        && error.message.includes('button')
        && error.message.includes('Missing')
        && error.message.includes('Next:'),
    );
  });
});

test('observe refuses a locator that matches more than one element in a state', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('duplicate-action', { role: 'button', name: 'Duplicate' })]),
        pageStates: [pageStates[0]],
      }),
      (error) => error.message.includes('duplicate-action')
        && error.message.includes('button')
        && error.message.includes('Duplicate')
        && error.message.includes('matched 2 elements')
        && error.message.includes('Next:'),
    );
  });
});

test('the CLI writes observed.json that validates against the observed schema', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));

  await withFixture(async (url) => {
    const input = wireframe([
      need('composer-action', { role: 'button', name: 'Compose' }),
      need('semantic-only'),
    ]);
    writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(input, null, 2)}\n`);
    writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
      originalUrl: url,
      rebuiltUrl: url,
      commit: '0123456789abcdef0123456789abcdef01234567',
      pageStates,
    }, null, 2)}\n`);

    const result = await execFileAsync(process.execPath, [observeStep, '--job', job], {
      cwd: repository,
      encoding: 'utf8',
    });
    assert.match(result.stdout, /observed\.json/u);

    const outputFile = path.join(job, 'observed.json');
    const output = JSON.parse(readFileSync(outputFile, 'utf8'));
    assert.equal(output.commit, '0123456789abcdef0123456789abcdef01234567');
    assert.deepEqual(output.pageStates, ['rest', 'draft']);
    const validator = parseJsonSchema(readFileSync(observedSchema, 'utf8'), 'observed.schema.json');
    assert.doesNotThrow(() => validateJsonOutput(outputFile, validator, 'observed.schema.json'));
  });
});

test('the CLI refuses an original URL without HTTP 200 and gives the resume command', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-unreachable-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(wireframe([
    need('composer-action', { role: 'button', name: 'Compose' }),
  ]), null, 2)}\n`);
  writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
    originalUrl: 'http://127.0.0.1:1',
    rebuiltUrl: 'http://127.0.0.1:1',
    commit: '0123456789abcdef0123456789abcdef01234567',
    pageStates,
  }, null, 2)}\n`);

  await assert.rejects(
    execFileAsync(process.execPath, [observeStep, '--job', job], { cwd: repository, encoding: 'utf8' }),
    (error) => /start the original app at http:\/\/127\.0\.0\.1:1, then resume with engine try --resume/iu.test(error.stderr),
  );
});
