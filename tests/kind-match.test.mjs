// Diagnose: which components are on the screen, and which of the four each one is (card-needs.json).
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { diagnose } from '../atelier-engine/steps/diagnose.mjs';
import { catalogOfThatDay, designOfThatDay } from './helpers/real-job.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const run6 = path.join(root, 'tests/fixtures/adversarial-seams/run6');
const inputs = ['job.json', 'wireframe.json', 'match.json', 'behaviours.json'];

// The real outputs of Craft and Match on the phone's chat screen. `change` edits them in a copy.
async function rowsOf({ platform = 'mobile', change = () => {} } = {}) {
  const jobFolder = mkdtempSync(path.join(tmpdir(), 'card-needs-'));
  try {
    for (const name of inputs) cpSync(path.join(run6, name), path.join(jobFolder, name));
    const read = (name) => JSON.parse(readFileSync(path.join(jobFolder, name), 'utf8'));
    const wireframe = read('wireframe.json');
    const match = read('match.json');
    change({ needs: wireframe.needs, matches: match.matches });
    writeFileSync(path.join(jobFolder, 'wireframe.json'), JSON.stringify(wireframe));
    writeFileSync(path.join(jobFolder, 'match.json'), JSON.stringify(match));
    writeFileSync(path.join(jobFolder, 'job.json'), JSON.stringify({ ...read('job.json'), platform }));
    await diagnose({ jobFolder, catalog: catalogOfThatDay(), design: designOfThatDay() });
    const written = read('card-needs.json');
    for (const older of ['kind-matches.json', 'recipe-requirements.json']) assert.ok(!existsSync(path.join(jobFolder, older)), older);
    return written;
  } finally { rmSync(jobFolder, { recursive: true }); }
}
const rowOf = (needs, id) => needs.rows.find((row) => row.id === id);
const NEW = (id, what = 'A dial') => ({
  id, what, purpose: 'Turns.', role: 'spinbutton', states: [], parts: [], triggers: ['none'], parent: 'usage-panel',
});

test('the rows that the probe gave to the model come out of the real job as they were', async () => {
  const needs = await rowsOf();
  assert.equal(needs.jobId, 'try-apply-chat-6');
  assert.equal(needs.platform, 'mobile');
  assert.deepEqual(rowOf(needs, 'overlays.shared.Popover'), {
    id: 'overlays.shared.Popover', tier: 3, platform: 'mobile', status: 'no-card', needs: ['usage-panel'],
    inside: [
      { need: 'context-heading', id: 'none' },
      { need: 'context-usage-summary', id: 'controls.shared.badge' },
      { need: 'usage-tabs', id: 'patterns.shared.Tabs' },
    ],
  });
  assert.deepEqual(rowOf(needs, 'controls.shared.tabTrigger'), {
    id: 'controls.shared.tabTrigger', tier: 2, platform: 'mobile', status: 'no-card',
    needs: ['openrouter-tab', 'chatgpt-tab', 'caelos-provider-tab', 'qwen-provider-tab'], inside: [],
  });
});

test('each row says which of the four it is', async () => {
  const mobile = await rowsOf();
  assert.equal(rowOf(mobile, 'controls.shared.button').status, 'has-card');
  assert.deepEqual(mobile.rows.filter(({ status }) => status === 'new').map(({ name, needs }) => [name, needs]), [
    ['meter', ['context-meter-indicator']], ['heading', ['context-heading']],
    ['audio-player', ['docked-voice-player']], ['slider', ['reasoning-effort-slider']],
  ]);
  assert.equal(mobile.rows.filter(({ status }) => status === 'no-card').length, mobile.rows.length - 5);
  // A card of the other platform: phone and desktop are two interfaces, and one id has one card.
  const permission = ({ matches }) => {
    Object.assign(matches.find(({ need }) => need === 'composer-notice'), { match: 'overlays.shared.alert-permission' });
  };
  const row = rowOf(await rowsOf({ change: permission }), 'overlays.shared.alert-permission');
  assert.deepEqual([row.status, row.platform, row.tier], ['other-platform', 'mobile', 3]);
  assert.equal(rowOf(await rowsOf({ platform: 'desktop', change: permission }), 'overlays.shared.alert-permission').status, 'has-card');
});

test('a piece belongs to the component that it is a piece of', async () => {
  const needs = await rowsOf();
  // Fields and buttons that Match placed in a slot of the composer.
  const composer = rowOf(needs, 'units.chat.composer-root');
  assert.deepEqual(composer.needs, ['composer']);
  assert.ok(composer.inside.some(({ need }) => need === 'composer-notice'));
  assert.ok(!composer.inside.some(({ need }) => ['send-message-control', 'composer-toolbar', 'message-input'].includes(need)));
  // The author, the words and the time of a message.
  const message = rowOf(needs, 'units.chat.conversationMessage');
  assert.deepEqual(message.needs, ['message-bubble', 'reader-message-body']);
  assert.deepEqual(message.inside, [{ need: 'delivery-receipt', id: 'units.chat.chatStatus' }]);
  // Every place is on one row, or is a piece of a place that is.
  const all = needs.rows.flatMap((row) => row.needs);
  assert.equal(new Set(all).size, all.length);
});

test('a component does not hold itself', async () => {
  for (const row of (await rowsOf()).rows) assert.ok(!row.inside.some(({ id }) => id === row.id && id !== 'none'), row.id);
});

test('one new component in five places is one row', async () => {
  const places = ['one', 'two', 'three', 'four', 'five'];
  const { rows } = await rowsOf({ change: ({ needs, matches }) => {
    needs.push(...places.map((id) => NEW(id)));
    matches.push(...places.map((need) => ({ need, match: 'none, new kind', kind: 'dial', parent: 'usage-panel' })));
  } });
  const row = rows.filter(({ name }) => name === 'dial');
  assert.equal(row.length, 1);
  assert.deepEqual(row[0], {
    id: 'none', name: 'dial', what: 'A dial. Turns.', tier: null, platform: 'mobile', status: 'new', needs: places, inside: [],
  });
});

test('what Match found nothing for and is no component of its own is no new component', async () => {
  const { rows } = await rowsOf({ change: ({ needs, matches }) => {
    needs.push({ ...NEW('layout'), role: 'visual', markup: true }, { ...NEW('dot'), role: 'visual', partOf: 'usage-panel' });
    matches.push({ need: 'layout', match: 'none' }, { need: 'dot', match: 'none' });
  } });
  assert.ok(!rows.some(({ needs }) => needs.includes('layout') || needs.includes('dot')));
});

test('a match that is in no catalog file and has no card stops the run, as before', async () => {
  const wrong = ({ matches }) => { matches.find(({ need }) => need === 'composer-notice').match = 'overlays.shared.nothing'; };
  await assert.rejects(rowsOf({ change: wrong }), /overlays\.shared\.nothing matched 0 catalog entries/u);
});

test('a job that states no platform is refused: a card is for one platform', async () => {
  await assert.rejects(rowsOf({ platform: null }), /platform null is not mobile, desktop or shared/u);
  await assert.rejects(rowsOf({ platform: 'shared' }), /platform is "shared", and a screen is built from the components of one platform; set mobile or desktop/u);
});
