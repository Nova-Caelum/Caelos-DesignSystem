import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { readEvents } from '../atelier-engine/lib/events.mjs';
import { serveStatic } from '../scripts/behaviour-check/run-behaviours.mjs';

const fixture = fileURLToPath(new URL('fixtures/repeated-template/', import.meta.url));
const repository = fileURLToPath(new URL('..', import.meta.url));
const execFileAsync = promisify(execFile);
const commit = '1234567890abcdef1234567890abcdef12345678';
const validate = name => parseJsonSchema(
  readFileSync(path.join(repository, 'atelier-engine', 'contracts', name + '.schema.json'), 'utf8'), name,
);

test('repeated template stored Craft answer passes the closed schema', () => {
  const file = path.join(fixture, 'wireframe.json');
  const check = validate('craft');
  const frame = validateJsonOutput(file, check);
  for (const invalid of [
    { role: 'button', within: { name: 'Flows', role: 'navigation', extra: true } },
    { tag: 'SVG', inside: 'flow' },
    { part: 'flow-icon', inside: '' },
    { tag: 'svg', part: 'flow-icon', inside: 'flow' },
  ]) {
    frame.needs[1].observedAs = invalid;
    assert.equal(check(frame), false);
  }
});

function repeatedTemplateJob(t, through) {
  const root = mkdtempSync(path.join(tmpdir(), 'repeated-template-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const job = path.join(root, 'job');
  const replay = path.join(root, 'replay');
  const chain = JSON.parse(readFileSync(path.join(repository, 'atelier-engine/chains/apply-try.chain.json'), 'utf8'));
  const end = chain.steps.findIndex(({ step }) => step === through);
  assert.ok(end >= 0);
  const steps = chain.steps.slice(0, end + 1);
  for (const folder of [job, replay]) {
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'chain.json'), JSON.stringify({ chain: chain.chain, steps, commit }));
  }
  copyFileSync(path.join(fixture, 'source-screen'), path.join(job, 'source-screen'));
  for (const output of ['wireframe.json', 'match.json']) {
    copyFileSync(path.join(fixture, output), path.join(replay, output));
  }
  writeFileSync(path.join(job, 'job.json'), JSON.stringify({ chain: chain.chain, id: 'flow-nav', platform: 'mobile' }));
  writeFileSync(path.join(job, 'behaviours.json'), JSON.stringify({ screen: 'source-screen', lines: [] }));
  return { job, replay };
}

async function replayTemplate({ job, replay }, steps) {
  await execFileAsync(process.execPath, [
    '--input-type=module', '-e', `
      import { runJob } from './atelier-engine/lib/run.mjs';
      const [job, replay] = process.argv.slice(1);
      if (!runJob(job, { model: 'replay:' + replay, catalogCheck() {} }).complete) process.exitCode = 1;
    `, job, replay,
  ], { cwd: repository });
  const events = readEvents(job);
  assert.deepEqual(events.filter(event => event.kind === 'node.exit').map(event => event.node), steps);
  const craft = events.find(event => event.kind === 'node.exit' && event.node === 'craft');
  assert.deepEqual(craft.craft_anchors.anchors.map(({ need }) => need), ['flows', 'flow', 'flow-icon']);
  assert.equal(readFileSync(path.join(job, 'wireframe.json'), 'utf8'),
    readFileSync(path.join(fixture, 'wireframe.json'), 'utf8'));
}

test('the repeated template replays through Craft, Match and Diagnose', async (t) => {
  const context = repeatedTemplateJob(t, 'diagnose');
  await replayTemplate(context, ['craft', 'match', 'diagnose']);
});

test('the runner replays Craft and Match and observes a repeated template in two page states', async (t) => {
  const context = repeatedTemplateJob(t, 'observe');
  const server = await serveStatic(fixture);
  t.after(() => server.close());
  writeFileSync(path.join(context.job, 'observe.json'), JSON.stringify({
    originalUrl: server.url, commit, pageStates: [
      { name: 'rest', before: [] },
      { name: 'files', before: [{ click: { role: 'button', name: 'Files' } }] },
    ],
  }));
  await replayTemplate(context, ['craft', 'match', 'diagnose', 'observe']);
  const { needs } = validateJsonOutput(path.join(context.job, 'observed.json'), validate('observed'));
  assert.deepEqual(needs.flow.notObserved, ['disabled']);
  for (const [state, text] of [['rest', 'C'], ['files', 'F']]) {
    for (const id of ['flow', 'flow-icon']) {
      assert.equal(needs[id].states[state].instances, 4);
      const [selected] = needs[id].states[state].copies;
      assert.deepEqual(selected.as, ['selected']);
      assert.equal(selected.text, text);
    }
    assert.equal(needs.flow.states[state].copies[0].style['background-color'], 'rgb(0, 0, 255)');
  }
});

test('repeated template observation schema accepts state groups and rejects extra fields', () => {
  const check = validate('observed');
  const fields = Object.keys(check.schema.$defs.style.properties);
  const style = Object.fromEntries(fields.map(property => [property, '']));
  const measurement = { disabled: false, visible: true, box: [28, 28], text: 'Chat', style };
  const selected = { ...measurement, as: ['selected'], evidence: ['aria-current'], instances: 1 };
  const state = { ...measurement, instances: 2, copies: [selected], widths: [28, 36] };
  const observation = {
    url: 'http://example.test', commit, pageStates: ['rest'],
    needs: { flow: { found: true, notObserved: ['disabled'], states: { rest: state } } },
  };
  assert.equal(check(observation), true, JSON.stringify(check.errors));
  assert.equal(check({ ...observation, needs: { flow: { ...observation.needs.flow, extra: true } } }), false);
  selected.extra = true;
  assert.equal(check(observation), false);
});
