import assert from 'node:assert/strict';
import {
  cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classify } from '../atelier-engine/steps/classify.mjs';
import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { declareShared } from './fixtures/declared-catalog.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'classify');

function makeJob(t) {
  const jobFolder = mkdtempSync(path.join(tmpdir(), 'engine-classify-'));
  t.after(() => rmSync(jobFolder, { recursive: true, force: true }));
  cpSync(path.join(fixtures, 'match.json'), path.join(jobFolder, 'match.json'));
  cpSync(path.join(fixtures, 'observed.fixture'), path.join(jobFolder, 'observed.json'));
  writeFileSync(path.join(jobFolder, 'job.json'), '{ "platform": "mobile" }\n');
  return jobFolder;
}

// These tests check how roles layer, not platforms: the job reads a declared copy of the real catalog.
function sharedCatalog(jobFolder) {
  const folder = path.join(jobFolder, 'catalog');
  cpSync(path.join(repository, 'token_catalog'), folder, { recursive: true });
  return declareShared(folder);
}

function row(dispositions, need, state, property) {
  return dispositions.rows.find((candidate) => (
    candidate.need === need && candidate.state === state && candidate.property === property
  ));
}

test('classify assigns exact identity outcomes and records the send evidence', (t) => {
  const jobFolder = makeJob(t);
  classify({ jobFolder, catalogDirectory: path.join(fixtures, 'catalog') });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  const send = row(dispositions, 'send-message-button', 'draft', 'background-color');
  assert.deepEqual(send.canon, {
    role: 'toolbar.sendFill',
    token: 'sys.color.action-blue',
    value: 'rgb(103, 139, 236)',
    entry: 'units.chat.composer-root',
    status: 'draft',
  });
  assert.equal(send.observed, 'rgb(70, 86, 130)');
  assert.notEqual(send.observed, send.canon.value);
  assert.equal(send.outcome, 'apply');

  const live = row(dispositions, 'live-conversation-button', 'rest', 'color');
  assert.equal(live.outcome, 'match');
  assert.equal(live.canon.role, 'toolbar.disabled');
  assert.equal(live.canon.token, 'sys.color.text-faint');
  assert.equal(live.canon.status, 'canon');
  assert.equal(dispositions.rows.some(({ need, state }) => (
    (need === 'send-message-button' && state === 'rest')
      || (need === 'live-conversation-button' && state === 'draft')
      || (need === 'plain-tonal-button' && state === 'draft')
  )), false);

  const tonal = row(dispositions, 'plain-tonal-button', 'rest', 'background-color');
  assert.equal(tonal.canon, undefined);
  assert.equal(tonal.outcome, 'tokenize');
  assert.ok(tonal.tokens.includes('sys.color.elevated-2'));
  const normalizedLength = row(dispositions, 'plain-tonal-button', 'rest', 'padding-left');
  assert.equal(normalizedLength.outcome, 'tokenize');
  assert.ok(normalizedLength.tokens.includes('base.space.px-16'));
  assert.equal(row(dispositions, 'unmatched-value', 'rest', 'border-top-width').outcome, 'fill');
  assert.equal(row(dispositions, 'novel-widget', 'rest', 'opacity').outcome, 'new-kind');
  assert.equal(dispositions.summary.apply, 1);
  assert.equal(dispositions.summary.match, 1);
  assert.equal(dispositions.summary.tokenize, 2);
  assert.equal(dispositions.summary.fill, 1);
  assert.equal(dispositions.summary['new-kind'], 1);
  const schemaFile = path.join(repository, 'atelier-engine', 'contracts', 'dispositions.schema.json');
  const schema = parseJsonSchema(readFileSync(schemaFile, 'utf8'), 'dispositions.schema.json');
  assert.doesNotThrow(() => validateJsonOutput(
    path.join(jobFolder, 'dispositions.json'), schema,
  ));

  const identity = JSON.parse(readFileSync(path.join(jobFolder, 'identity-match.json'), 'utf8'));
  assert.deepEqual(identity, {
    send_button: {
      need: 'send-message-button',
      entry: 'units.chat.composer-root',
      slot: 'toolbar.send',
      outcomes: ['apply'],
    },
  });
});

test('classify fails with the need and role path when a role cannot resolve', (t) => {
  const jobFolder = makeJob(t);
  const matchFile = path.join(jobFolder, 'match.json');
  const match = JSON.parse(readFileSync(matchFile, 'utf8'));
  match.matches.find(({ need }) => need === 'send-message-button')
    .roles.draft['background-color'] = 'toolbar.missing';
  writeFileSync(matchFile, `${JSON.stringify(match, null, 2)}\n`);

  assert.throws(
    () => classify({ jobFolder, catalogDirectory: path.join(fixtures, 'catalog') }),
    /send-message-button.*toolbar\.missing/s,
  );
  const failed = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  assert.equal(failed.summary.unresolved, 1);
  assert.equal(readFileSync(matchFile, 'utf8').includes('toolbar.missing'), true);
});

function setRoles(jobFolder, need, roles) {
  const matchFile = path.join(jobFolder, 'match.json');
  const match = JSON.parse(readFileSync(matchFile, 'utf8'));
  match.matches.find((candidate) => candidate.need === need).roles = roles;
  writeFileSync(matchFile, `${JSON.stringify(match, null, 2)}\n`);
}

test('classify reads element-state roles: default for the enabled look, disabled for the disabled look', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'send-message-button', { default: { 'background-color': 'toolbar.sendFill' } });
  classify({ jobFolder, catalogDirectory: path.join(fixtures, 'catalog') });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  const send = row(dispositions, 'send-message-button', 'draft', 'background-color');
  assert.equal(send.outcome, 'apply');
  assert.equal(send.canon.token, 'sys.color.action-blue');
  assert.equal(row(dispositions, 'live-conversation-button', 'rest', 'color').outcome, 'match');
  const identity = JSON.parse(readFileSync(path.join(jobFolder, 'identity-match.json'), 'utf8'));
  assert.deepEqual(identity.send_button.outcomes, ['apply']);
});

test('classify layers disabled roles over default roles property by property', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'live-conversation-button', {
    default: {
      'border-top-left-radius': 'toolbar.corner',
      color: 'toolbar.supporting',
    },
    disabled: { color: 'toolbar.disabled' },
  });
  const observedFile = path.join(jobFolder, 'observed.json');
  const observed = JSON.parse(readFileSync(observedFile, 'utf8'));
  const style = observed.needs['live-conversation-button'].states.rest.style;
  style['border-top-left-radius'] = '50%';
  writeFileSync(observedFile, `${JSON.stringify(observed, null, 2)}\n`);

  classify({ jobFolder, catalogDirectory: sharedCatalog(jobFolder) });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  const radius = row(dispositions, 'live-conversation-button', 'rest', 'border-top-left-radius');
  assert.equal(radius.outcome, 'apply');
  assert.equal(radius.canon.role, 'toolbar.corner');
  assert.equal(radius.canon.value, '12px');
  assert.equal(row(dispositions, 'live-conversation-button', 'rest', 'color').canon.role, 'toolbar.disabled');
});

test('classify makes border colour follow the colour canon when both observed colours match', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'send-message-button', {
    default: { color: 'toolbar.supporting' },
  });
  const observedFile = path.join(jobFolder, 'observed.json');
  const observed = JSON.parse(readFileSync(observedFile, 'utf8'));
  const style = observed.needs['send-message-button'].states.draft.style;
  style.color = 'rgb(226, 125, 113)';
  style['border-top-color'] = style.color;
  writeFileSync(observedFile, `${JSON.stringify(observed, null, 2)}\n`);

  classify({ jobFolder, catalogDirectory: sharedCatalog(jobFolder) });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  const color = row(dispositions, 'send-message-button', 'draft', 'color');
  const border = row(dispositions, 'send-message-button', 'draft', 'border-top-color');
  assert.equal(color.outcome, 'apply');
  assert.equal(border.outcome, 'apply');
  assert.equal(border.follows, 'color');
  assert.deepEqual(border.canon, color.canon);
  const schemaFile = path.join(repository, 'atelier-engine', 'contracts', 'dispositions.schema.json');
  const schema = parseJsonSchema(readFileSync(schemaFile, 'utf8'), 'dispositions.schema.json');
  assert.doesNotThrow(() => validateJsonOutput(path.join(jobFolder, 'dispositions.json'), schema));
});

test('classify does not make border colour follow color when the observed colours differ', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'send-message-button', {
    default: { color: 'toolbar.supporting' },
  });
  const observedFile = path.join(jobFolder, 'observed.json');
  const observed = JSON.parse(readFileSync(observedFile, 'utf8'));
  const style = observed.needs['send-message-button'].states.draft.style;
  style.color = 'rgb(226, 125, 113)';
  style['border-top-color'] = 'rgb(37, 37, 46)';
  writeFileSync(observedFile, `${JSON.stringify(observed, null, 2)}\n`);

  classify({ jobFolder });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  const border = row(dispositions, 'send-message-button', 'draft', 'border-top-color');
  assert.equal(border.follows, undefined);
  assert.equal(border.canon, undefined);
  assert.notEqual(border.outcome, 'apply');
});

test('classify fails naming a roles key that is neither an element state nor a page state', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'send-message-button', { hover: { 'background-color': 'toolbar.sendFill' } });
  assert.throws(
    () => classify({ jobFolder, catalogDirectory: path.join(fixtures, 'catalog') }),
    /send-message-button.*"hover".*default.*disabled.*Next:/s,
  );
});

test('classify records a role no catalog token carries as a catalog gap and keeps going', (t) => {
  const jobFolder = makeJob(t);
  setRoles(jobFolder, 'send-message-button', {
    default: { 'background-color': 'toolbar.sendFill', color: 'toolbar.sendForeground' },
  });
  const observedFile = path.join(jobFolder, 'observed.json');
  const observed = JSON.parse(readFileSync(observedFile, 'utf8'));
  const sendStates = observed.needs['send-message-button'].states;
  const liveRest = observed.needs['live-conversation-button'].states.rest;
  sendStates.draft = { ...sendStates.draft, style: { ...sendStates.draft.style, color: liveRest.style.color } };
  writeFileSync(observedFile, `${JSON.stringify(observed, null, 2)}\n`);
  classify({ jobFolder, catalogDirectory: path.join(fixtures, 'catalog') });

  const dispositions = JSON.parse(readFileSync(path.join(jobFolder, 'dispositions.json'), 'utf8'));
  assert.deepEqual(dispositions.catalogGaps, [{
    need: 'send-message-button',
    role: 'toolbar.sendForeground',
    figmaName: 'controls/shared/button/foreground',
  }]);
  assert.equal(row(dispositions, 'send-message-button', 'draft', 'background-color').outcome, 'apply');
  const color = row(dispositions, 'send-message-button', 'draft', 'color');
  assert.equal(color.canon, undefined);
  assert.notEqual(color.outcome, 'apply');
  const schemaFile = path.join(repository, 'atelier-engine', 'contracts', 'dispositions.schema.json');
  const schema = parseJsonSchema(readFileSync(schemaFile, 'utf8'), 'dispositions.schema.json');
  assert.doesNotThrow(() => validateJsonOutput(path.join(jobFolder, 'dispositions.json'), schema));
});
