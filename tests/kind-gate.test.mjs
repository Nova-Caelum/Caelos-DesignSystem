import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runJob } from '../atelier-engine/lib/run.mjs';
import { confirmKindAnswers } from '../atelier-engine/steps/kind-gate.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(repository, 'atelier-engine', 'cli.mjs');
const gate = path.join(repository, 'atelier-engine', 'steps', 'kind-gate.mjs');
const header = 'INTEGRATE STEP: RUN PAUSED — CONFIRM NEW TEMPLATE ADDITION';
const fixtureCommit = '1234567890abcdef1234567890abcdef12345678';

function writeJson(folder, name, value) {
  writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
}

function candidate(kind, failedGate, extra = {}) {
  return { kind, ...(failedGate ? { failedGate } : {}), ...extra };
}

function match(need, role, outcome, candidates, extra = {}) {
  return {
    need, role, outcome, candidates, roleStatus: 'open', ...extra,
  };
}

function makeJob(t, needs, { reference = false } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'kind-gate-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeJson(folder, 'job.json', { id: 'kind-gate-fixture', chain: 'fixture-kind-gate' });
  writeJson(folder, 'kind-matches.json', {
    needs,
    counts: {
      reuse: needs.filter(({ outcome }) => outcome === 'reuse').length,
      extend: needs.filter(({ outcome }) => outcome === 'extend').length,
      new: needs.filter(({ outcome }) => outcome === 'new').length,
      tie: needs.filter(({ outcome }) => outcome === 'confirm-tie').length,
      refused: needs.filter(({ outcome }) => outcome === 'refused').length,
    },
  });
  writeJson(folder, 'chain.json', {
    chain: 'fixture-kind-gate',
    commit: fixtureCommit,
    steps: [{
      step: 'kind-gate',
      kind: 'script',
      script: 'atelier-engine/steps/kind-gate.mjs',
      inputs: ['kind-matches.json'],
      outputs: ['kind-decisions.json', 'kind-confirm.md', 'kind-confirm.json'],
      check: 'npm run check:catalog',
    }],
  });
  if (reference) {
    mkdirSync(path.join(folder, 'reference'));
    writeFileSync(path.join(folder, 'reference', 'switch.png'), 'fixture image\n');
  }
  return folder;
}

function runGate(folder) {
  return spawnSync(process.execPath, [gate, 'kind-gate', '--job', folder], {
    cwd: repository,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function decisions(folder) {
  return JSON.parse(readFileSync(path.join(folder, 'kind-decisions.json'), 'utf8'));
}

test('(a) all reuse writes decisions, exits zero, and prints no message', (t) => {
  const folder = makeJob(t, [
    match('primary-action', 'button', 'reuse', [candidate('button')], { kind: 'button' }),
  ]);

  const result = runGate(folder);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.deepEqual(decisions(folder), {
    needs: [{ need: 'primary-action', decision: 'reuse button' }],
  });
});

test('(b) one NEW pauses the run, pins the header, and records run.pause', (t) => {
  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [
      candidate('button', 'role'),
      candidate('input', 'role'),
    ]),
    match('deferred-document', 'graphics-document', 'refused', [], { roleStatus: 'deferred' }),
  ], { reference: true });

  const direct = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');
  assert.equal(direct.status, 75, direct.stderr);
  assert.equal(message.split('\n')[0], header);
  assert.equal(direct.stdout, message);
  assert.match(message, /1\. proposed NEW kind "switch" \(ARIA role: switch\)/u);
  assert.match(message, /Members:\n   - switch-control/u);
  assert.match(message, /Why no reuse: button: role differs \(switch ≠ button\); input: role differs \(switch ≠ textbox\)/u);
  assert.doesNotMatch(message, /Reference:/u);
  assert.match(message, /1 decisions covering 1 components \(0 reused automatically, 0 part of an existing kind\)/u);
  assert.match(message, /deferred-document — REFUSED/u);
  assert.match(message, /Nothing is built until you answer\.\n$/u);

  const run = spawnSync(process.execPath, [cli, 'run', '--job', folder], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const rendered = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, rendered);
  const events = readFileSync(path.join(folder, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  assert.ok(events.some(({ kind, status, step }) => kind === 'run.pause' && status === 'waiting' && step === 'kind-gate'));
});

test('(c) ae confirm records an answer and the next run resumes the gate', (t) => {
  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [candidate('button', 'role')]),
  ]);
  const paused = runJob(folder, { catalogCheck: () => {} });
  assert.equal(paused.complete, false);

  const confirm = spawnSync(process.execPath, [cli, 'confirm', '--job', folder, '1=new:switch'], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(confirm.status, 0, confirm.stderr);
  assert.match(confirm.stdout, /All decisions answered\./u);

  const resumed = runJob(folder, { catalogCheck: () => {} });
  assert.deepEqual(resumed, { complete: true, resumed: true });
  assert.deepEqual(decisions(folder), {
    needs: [{ need: 'switch-control', decision: 'new switch' }],
  });
  const events = readFileSync(path.join(folder, 'events.jsonl'), 'utf8')
    .trim().split('\n').map(JSON.parse);
  assert.ok(events.some(({ kind }) => kind === 'run.resume'));
  assert.ok(events.some(({ kind, node }) => kind === 'node.exit' && node === 'kind-gate'));
  assert.equal(events.filter(({ kind, node }) => kind === 'node.enter' && node === 'kind-gate').length, 2);
});

test('(d) an invalid answer names the decision and its allowed answers', (t) => {
  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [candidate('button', 'role')]),
  ]);

  const result = spawnSync(process.execPath, [cli, 'confirm', '--job', folder, '1=extend'], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /decision 1/u);
  assert.match(result.stderr, /new:<kindName> \| reuse:<kind> \| not-now/u);
});

test('(e) a TIE lists both passing candidates', (t) => {
  const folder = makeJob(t, [
    match('button-control', 'button', 'confirm-tie', [
      candidate('button'),
      candidate('disclosure'),
      candidate('input', 'role'),
    ]),
  ]);

  const result = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');

  assert.equal(result.status, 75, result.stderr);
  assert.match(message, /proposed TIE between "button", "disclosure"/u);
  assert.match(message, /Why no reuse: button: all gates pass \(tie\); disclosure: all gates pass \(tie\); input: role differs \(button ≠ textbox\)/u);
});

test('(f) missing states and parts use the fixed reason format', (t) => {
  const folder = makeJob(t, [
    match('pressed-image', 'button', 'extend', [
      candidate('button', 'states', { missingStates: ['aria-pressed'] }),
      candidate('disclosure', 'parts', { missingParts: ['image'] }),
    ]),
  ]);

  const result = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');

  assert.equal(result.status, 75, result.stderr);
  assert.match(message, /Why no reuse: button: states: missing aria-pressed; disclosure: parts: missing image/u);
});

test('(g) the pinned header lives in exactly one place under engine', () => {
  const files = readdirSync(path.join(repository, 'atelier-engine'), { recursive: true })
    .map((file) => path.join(repository, 'atelier-engine', String(file)))
    .filter((file) => statSync(file).isFile());
  const occurrences = files.flatMap((file) => readFileSync(file, 'utf8').split(header).slice(1).map(() => file));
  assert.equal(occurrences.length, 1, occurrences.join('\n'));
});

test('(h) NEW needs with one role form one decision whose answer applies to every member', (t) => {
  const folder = makeJob(t, [
    match('open-file-action', 'menuitem', 'new', [candidate('button', 'role')]),
    match('close-file-action', 'menuitem', 'new', [candidate('button', 'role')]),
    match('rename-file-action', 'menuitem', 'new', [candidate('button', 'role')]),
    match('primary-action', 'button', 'reuse', [candidate('button')], { kind: 'button' }),
  ]);

  const paused = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');

  assert.equal(paused.status, 75, paused.stderr);
  assert.equal(message.split('\n')[0], header);
  assert.match(message, /1 decisions covering 3 components \(1 reused automatically, 0 part of an existing kind\)/u);
  assert.equal((message.match(/^\d+\./gmu) ?? []).length, 1);
  assert.match(message, /1\. proposed NEW kind "menuitem" \(ARIA role: menuitem\)/u);
  assert.match(message, /Members:\n   - open-file-action\n   - close-file-action\n   - rename-file-action/u);
  assert.doesNotMatch(message, /Reference:/u);

  const confirm = spawnSync(process.execPath, [cli, 'confirm', '--job', folder, '1=new:menuitem'], {
    cwd: repository, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(confirm.status, 0, confirm.stderr);
  assert.equal(runGate(folder).status, 0);
  assert.deepEqual(decisions(folder), {
    needs: [
      { need: 'open-file-action', decision: 'new menuitem' },
      { need: 'close-file-action', decision: 'new menuitem' },
      { need: 'rename-file-action', decision: 'new menuitem' },
      { need: 'primary-action', decision: 'reuse button' },
    ],
  });
});

test('(i) EXTEND needs with the same template and exact additions form one decision', (t) => {
  const folder = makeJob(t, [
    match('model-selector', 'button', 'extend', [
      candidate('button', 'states', { missingStates: ['aria-expanded'], missingParts: [] }),
    ]),
    match('attachment-selector', 'button', 'extend', [
      candidate('button', 'states', { missingStates: ['aria-expanded'], missingParts: [] }),
    ]),
  ]);

  const paused = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');

  assert.equal(paused.status, 75, paused.stderr);
  assert.match(message, /1 decisions covering 2 components \(0 reused automatically, 0 part of an existing kind\)/u);
  assert.equal((message.match(/^\d+\./gmu) ?? []).length, 1);
  assert.match(message, /1\. proposed EXTEND "button" \(add: state aria-expanded\) \(ARIA role: button\)/u);
  assert.match(message, /Members:\n   - model-selector\n   - attachment-selector/u);
  assert.equal((message.match(/button: states: missing aria-expanded/gu) ?? []).length, 1);
});

test('(j) decisions order NEW by group size, then EXTEND, then TIE, then refused needs', (t) => {
  const folder = makeJob(t, [
    match('single-switch', 'switch', 'new', [candidate('button', 'role')]),
    match('first-menu-item', 'menuitem', 'new', [candidate('button', 'role')]),
    match('second-menu-item', 'menuitem', 'new', [candidate('button', 'role')]),
    match('expanded-button', 'button', 'extend', [
      candidate('button', 'states', { missingStates: ['aria-expanded'] }),
    ]),
    match('ambiguous-button', 'button', 'confirm-tie', [candidate('button'), candidate('disclosure')]),
    match('deferred-document', 'graphics-document', 'refused', [], { roleStatus: 'deferred' }),
  ]);

  const result = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');

  assert.equal(result.status, 75, result.stderr);
  const menu = message.indexOf('proposed NEW kind "menuitem"');
  const single = message.indexOf('proposed NEW kind "switch"');
  const extend = message.indexOf('proposed EXTEND "button"');
  const tie = message.indexOf('proposed TIE between "button", "disclosure"');
  const refused = message.indexOf('Refused needs (information only; no answer needed):');
  assert.ok(menu < single && single < extend && extend < tie && tie < refused, message);
});

test('(k) visual NEW needs group by role and sorted parts', (t) => {
  const folder = makeJob(t, [
    match('first-badge', 'visual', 'new', [], { parts: ['content', 'icon'] }),
    match('second-badge', 'visual', 'new', [], { parts: ['icon', 'content'] }),
    match('message-card', 'visual', 'new', [], { parts: ['content', 'title'] }),
  ]);

  const result = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');
  assert.equal(result.status, 75, result.stderr);
  assert.match(message, /2 decisions covering 3 components/u);
  assert.equal((message.match(/proposed NEW kind "visual"/gu) ?? []).length, 2);
  assert.match(message, /Members:\n   - first-badge\n   - second-badge/u);
  assert.match(message, /Members:\n   - message-card/u);
});

test('(l) information-only needs are listed and counted without requiring answers', (t) => {
  const folder = makeJob(t, [
    match('rename-chat-action', 'menuitem', 'part-of', [], { kind: 'menu' }),
    match('delete-chat-action', 'menuitem', 'part-of', [], { kind: 'menu' }),
    match('message-author', 'visual', 'part-of-need', [], { partOf: 'message' }),
    match('message-layout', 'visual', 'markup', []),
    match('status-badge', 'visual', 'new', [], { parts: ['content'] }),
  ]);

  const paused = runGate(folder);
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');
  assert.equal(paused.status, 75, paused.stderr);
  assert.match(message, /1 decisions covering 5 components \(0 reused automatically, 2 part of an existing kind\)/u);
  assert.match(message, /Information only \(no answer needed\):/u);
  assert.match(message, /Part of menu \(2\): rename-chat-action, delete-chat-action/u);
  assert.match(message, /Part of need message \(1\): message-author/u);
  assert.match(message, /Markup \(1\): message-layout/u);

  writeJson(folder, 'kind-confirm.json', { answers: { 1: 'new:badge' } });
  assert.equal(runGate(folder).status, 0);
  assert.deepEqual(decisions(folder), {
    needs: [
      { need: 'rename-chat-action', decision: 'part-of menu' },
      { need: 'delete-chat-action', decision: 'part-of menu' },
      { need: 'message-author', decision: 'part-of-need message' },
      { need: 'message-layout', decision: 'markup' },
      { need: 'status-badge', decision: 'new badge' },
    ],
  });
});

test('(m) a confirmed answer is reused by another job sharing the store', (t) => {
  const needs = [match('map-region', 'region', 'new', [candidate('button', 'role')])];
  const first = makeJob(t, needs);
  const second = makeJob(t, needs);
  const store = path.join(path.dirname(first), `kind-answers-${path.basename(first)}.json`);
  writeJson(first, 'job.json', { id: 'first-job', chain: 'fixture-kind-gate', kindAnswers: store });
  writeJson(second, 'job.json', { id: 'second-job', chain: 'fixture-kind-gate', kindAnswers: store });

  assert.equal(runGate(first).status, 75);
  assert.equal(confirmKindAnswers(first, ['1=new:region']), 'All decisions answered.\n');
  const questionKey = JSON.stringify(['new', 'region']);
  assert.equal(JSON.parse(readFileSync(store, 'utf8')).answers[questionKey].answer, 'new:region');

  const reused = runGate(second);
  assert.equal(reused.status, 0, reused.stderr);
  assert.deepEqual(decisions(second), {
    needs: [{ need: 'map-region', decision: 'new region' }],
  });
  assert.deepEqual(JSON.parse(readFileSync(path.join(second, 'kind-confirm.json'), 'utf8')).reused, {
    1: questionKey,
  });
});

test('(n) an invalid stored reuse answer is ignored for the current job', (t) => {
  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [candidate('input', 'role')]),
  ]);
  const store = path.join(folder, 'shared-kind-answers.json');
  const questionKey = JSON.stringify(['new', 'switch']);
  writeJson(folder, 'job.json', { id: 'invalid-reuse', chain: 'fixture-kind-gate', kindAnswers: store });
  writeJson(folder, 'shared-kind-answers.json', {
    answers: { [questionKey]: { answer: 'reuse:button', job: 'older-job', at: new Date(0).toISOString() } },
  });

  const result = runGate(folder);
  assert.equal(result.status, 75, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'kind-confirm.json'), 'utf8')), {
    answers: {},
    reused: {},
  });
});

test('(o) a job without kindAnswers never creates a kind answer store', (t) => {
  const explicit = makeJob(t, [
    match('map-region', 'region', 'new', [candidate('button', 'role')]),
  ]);
  const explicitStore = path.join(explicit, 'explicit-kind-answers.json');
  writeJson(explicit, 'job.json', {
    id: 'explicit-store', chain: 'fixture-kind-gate', kindAnswers: explicitStore,
  });
  assert.equal(runGate(explicit).status, 75);
  assert.equal(confirmKindAnswers(explicit, ['1=not-now']), 'All decisions answered.\n');
  assert.equal(existsSync(explicitStore), true, 'the explicit-store control must write its configured store');

  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [candidate('button', 'role')]),
  ]);
  const parentStore = path.join(path.dirname(folder), 'kind-answers.json');
  assert.equal(existsSync(parentStore), false, `unexpected pre-existing test file ${parentStore}`);

  assert.equal(runGate(folder).status, 75);
  assert.equal(confirmKindAnswers(folder, ['1=not-now']), 'All decisions answered.\n');
  assert.equal(runGate(folder).status, 0);
  assert.equal(existsSync(path.join(folder, 'kind-answers.json')), false);
  assert.equal(existsSync(parentStore), false);
});

test('(p) hand-written answers are stored on completion and malformed stores fail by path', (t) => {
  const folder = makeJob(t, [
    match('switch-control', 'switch', 'new', [candidate('button', 'role')]),
  ]);
  const store = path.join(folder, 'shared-kind-answers.json');
  const questionKey = JSON.stringify(['new', 'switch']);
  writeJson(folder, 'job.json', { id: 'hand-written', chain: 'fixture-kind-gate', kindAnswers: store });
  writeJson(folder, 'kind-confirm.json', { answers: { 1: 'new:switch' } });

  const completed = runGate(folder);
  assert.equal(completed.status, 0, completed.stderr);
  assert.equal(JSON.parse(readFileSync(store, 'utf8')).answers[questionKey].answer, 'new:switch');

  const malformed = makeJob(t, [
    match('map-region', 'region', 'new', [candidate('button', 'role')]),
  ]);
  const malformedStore = path.join(malformed, 'broken-kind-answers.json');
  writeJson(malformed, 'job.json', { id: 'malformed', chain: 'fixture-kind-gate', kindAnswers: malformedStore });
  writeFileSync(malformedStore, '{ definitely not json\n');
  const failed = runGate(malformed);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, new RegExp(malformedStore.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
});

test('(s) a mixed stored and open set pauses with only the open question', (t) => {
  const folder = makeJob(t, [
    match('map-region', 'region', 'new', [candidate('button', 'role')]),
    match('switch-control', 'switch', 'new', [candidate('button', 'role')]),
  ]);
  const store = path.join(folder, 'shared-kind-answers.json');
  const firstKey = JSON.stringify(['new', 'region']);
  const secondKey = JSON.stringify(['new', 'switch']);
  const original = { answer: 'new:region', job: 'older-job', at: new Date(0).toISOString() };
  writeJson(folder, 'job.json', { id: 'mixed-job', chain: 'fixture-kind-gate', kindAnswers: store });
  writeJson(folder, 'shared-kind-answers.json', { answers: { [firstKey]: original } });

  const paused = runGate(folder);
  assert.equal(paused.status, 75, paused.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'kind-confirm.json'), 'utf8')), {
    answers: { 1: 'new:region' },
    reused: { 1: firstKey },
  });
  const message = readFileSync(path.join(folder, 'kind-confirm.md'), 'utf8');
  assert.match(message, /Already answered: 1\. proposed NEW kind "region" .* = new:region \(from kind-answers\.json\)/u);
  assert.doesNotMatch(message, /^1\. proposed NEW kind/mu);
  assert.match(message, /^2\. proposed NEW kind "switch"/mu);

  assert.equal(confirmKindAnswers(folder, ['2=not-now']), 'All decisions answered.\n');
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, 'kind-confirm.json'), 'utf8')).reused, {
    1: firstKey,
  });
  const completed = runGate(folder);
  assert.equal(completed.status, 0, completed.stderr);
  const stored = JSON.parse(readFileSync(store, 'utf8')).answers;
  assert.deepEqual(stored[firstKey], original);
  assert.equal(stored[secondKey].answer, 'not-now');
});
