import assert from 'node:assert/strict';
import {
  mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { diagnose } from '../engine/steps/diagnose.mjs';

function writeJson(folder, name, value) {
  writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
}

function jobWith(needs) {
  const folder = mkdtempSync(path.join(tmpdir(), 'kind-match-'));
  writeJson(folder, 'wireframe.json', {
    container: 'plain',
    arrangement: [{ region: 'main', needs: needs.map(({ id }) => id) }],
    needs,
  });
  writeJson(folder, 'match.json', { matches: [] });
  return folder;
}

function need(id, role, states, parts) {
  return {
    id,
    what: `${id} control`,
    purpose: `Exercise the ${id} kind match`,
    role,
    states,
    parts,
    triggers: [],
  };
}

function candidate(match, kind) {
  return match.candidates.find((row) => row.kind === kind);
}

test('diagnose writes reuse, extend, new, and refused kind matches from real contracts', async (t) => {
  const folder = jobWith([
    need('button-need', 'button', ['active'], []),
    need('disclosure-need', 'button', ['aria-expanded'], ['trigger', 'panel']),
    need('switch-need', 'switch', ['aria-checked'], []),
    need('graphics-need', 'graphics-document', [], []),
    need('pressed-button-need', 'button', ['aria-pressed'], []),
  ]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));

  await diagnose({ jobFolder: folder, catalog: { entries: [] } });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  const matches = Object.fromEntries(result.needs.map((match) => [match.need, match]));

  assert.equal(matches['button-need'].outcome, 'reuse');
  assert.equal(matches['button-need'].kind, 'button');

  assert.equal(matches['disclosure-need'].outcome, 'reuse');
  assert.equal(matches['disclosure-need'].kind, 'disclosure');
  assert.equal(candidate(matches['disclosure-need'], 'button').failedGate, 'states');
  assert.deepEqual(candidate(matches['disclosure-need'], 'button').missingStates, ['aria-expanded']);

  assert.equal(matches['switch-need'].outcome, 'new');
  assert.equal(matches['switch-need'].roleStatus, 'open');
  assert.ok(matches['switch-need'].candidates.every((row) => row.failedGate === 'role'));

  assert.equal(matches['graphics-need'].outcome, 'refused');
  assert.equal(matches['graphics-need'].roleStatus, 'deferred');

  assert.equal(matches['pressed-button-need'].outcome, 'extend');
  assert.equal(Object.hasOwn(matches['pressed-button-need'], 'kind'), false);
  assert.equal(candidate(matches['pressed-button-need'], 'button').failedGate, 'states');
  assert.deepEqual(candidate(matches['pressed-button-need'], 'button').missingStates, ['aria-pressed']);
  assert.deepEqual(candidate(matches['pressed-button-need'], 'button').missingParts, []);

  assert.deepEqual(result.counts, {
    reuse: 2,
    extend: 1,
    new: 1,
    partOf: 0,
    partOfNeed: 0,
    markup: 0,
    tie: 0,
    refused: 1,
  });
});

test('diagnose reports a confirm-tie when two fixture contracts pass every gate', async (t) => {
  const folder = jobWith([
    need('tied-button-need', 'button', ['active'], []),
  ]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const contract = {
    role: 'button',
    roleAt: 'root',
    layers: 'record',
    states: ['active'],
    parts: [],
  };
  const templates = new Map([
    ['fixture-one', { contract: structuredClone(contract), file: 'fixture-one.mjs', requiredFields: [] }],
    ['fixture-two', { contract: structuredClone(contract), file: 'fixture-two.mjs', requiredFields: [] }],
  ]);

  await diagnose({ jobFolder: folder, catalog: { entries: [] }, templates });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  const [match] = result.needs;

  assert.equal(match.outcome, 'confirm-tie');
  assert.equal(Object.hasOwn(match, 'kind'), false);
  assert.deepEqual(
    match.candidates.filter((row) => row.failedGate === undefined).map(({ kind }) => kind),
    ['fixture-one', 'fixture-two'],
  );
  assert.deepEqual(result.counts, {
    reuse: 0,
    extend: 0,
    new: 0,
    partOf: 0,
    partOfNeed: 0,
    markup: 0,
    tie: 1,
    refused: 0,
  });
});

test('partOf and markup skip matching while child and new parts fold into the parent', async (t) => {
  const parent = need('message', 'visual', [], ['content']);
  parent.newParts = ['bubble'];
  const child = need('message-author', 'visual', [], []);
  child.partOf = 'message';
  child.newParts = ['author'];
  const layout = need('message-layout', 'visual', [], []);
  layout.markup = true;
  const folder = jobWith([parent, child, layout]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));

  await diagnose({ jobFolder: folder, catalog: { entries: [] } });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  const matches = Object.fromEntries(result.needs.map((row) => [row.need, row]));

  assert.equal(matches.message.outcome, 'new');
  assert.deepEqual(matches.message.parts, ['author', 'bubble', 'content']);
  assert.equal(matches['message-author'].outcome, 'part-of-need');
  assert.equal(matches['message-author'].partOf, 'message');
  assert.deepEqual(matches['message-author'].candidates, []);
  assert.equal(matches['message-layout'].outcome, 'markup');
  assert.deepEqual(matches['message-layout'].candidates, []);
  assert.equal(result.counts.partOfNeed, 1);
  assert.equal(result.counts.markup, 1);
});

test('newParts participate in matching and make an otherwise reusable need extend', async (t) => {
  const visual = need('status-card', 'visual', [], ['content']);
  visual.newParts = ['icon'];
  const folder = jobWith([visual]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const templates = new Map([['card', {
    contract: { role: 'visual', roleAt: 'root', layers: 'fixed', states: [], parts: ['content'], innerRoles: [] },
    file: 'card.mjs', requiredFields: [],
  }]]);

  await diagnose({ jobFolder: folder, catalog: { entries: [] }, templates });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  assert.equal(result.needs[0].outcome, 'extend');
  assert.deepEqual(candidate(result.needs[0], 'card').missingParts, ['icon']);
});

test('composite inner-role needs are part of their unique owning template', async (t) => {
  const folder = jobWith([
    need('menu-item', 'menuitem', [], []),
    need('tab-item', 'tab', ['aria-selected'], []),
    need('multiline-editor', 'textbox', ['aria-multiline'], []),
  ]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));

  await diagnose({ jobFolder: folder, catalog: { entries: [] } });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  const matches = Object.fromEntries(result.needs.map((match) => [match.need, match]));

  assert.deepEqual(
    [matches['menu-item'].outcome, matches['menu-item'].kind],
    ['part-of', 'menu'],
  );
  assert.deepEqual([matches['tab-item'].outcome, matches['tab-item'].kind], ['part-of', 'tabs']);
  assert.deepEqual(
    [matches['multiline-editor'].outcome, matches['multiline-editor'].kind],
    ['reuse', 'input'],
  );
  assert.equal(result.counts.partOf, 2);
});

test('diagnose reports behaviour pairs no need claims', async (t) => {
  const claimed = need('claimed', 'button', [], []);
  claimed.observedAs = { role: 'button', name: 'Save' };
  const folder = jobWith([claimed]);
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeJson(folder, 'behaviours.json', {
    lines: [{ steps: [
      { role: 'button', name: 'Save' },
      { role: 'button', name: 'Cancel' },
    ] }],
  });

  await diagnose({ jobFolder: folder, catalog: { entries: [] } });
  const result = JSON.parse(readFileSync(path.join(folder, 'kind-matches.json'), 'utf8'));
  assert.deepEqual(result.unclaimedBehaviour, [{ role: 'button', name: 'Cancel' }]);
});
