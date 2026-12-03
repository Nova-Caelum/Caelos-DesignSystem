import assert from 'node:assert/strict';
import {
  cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classify } from '../engine/steps/classify.mjs';
import { parseJsonSchema, validateJsonOutput } from '../engine/lib/clean-run.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'classify');

function makeJob(t) {
  const jobFolder = mkdtempSync(path.join(tmpdir(), 'engine-classify-'));
  t.after(() => rmSync(jobFolder, { recursive: true, force: true }));
  cpSync(path.join(fixtures, 'match.json'), path.join(jobFolder, 'match.json'));
  cpSync(path.join(fixtures, 'observed.fixture'), path.join(jobFolder, 'observed.json'));
  return jobFolder;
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
  });
  assert.equal(send.observed, 'rgb(70, 86, 130)');
  assert.notEqual(send.observed, send.canon.value);
  assert.equal(send.outcome, 'apply');

  const live = row(dispositions, 'live-conversation-button', 'rest', 'color');
  assert.equal(live.outcome, 'match');
  assert.equal(live.canon.role, 'toolbar.disabled');
  assert.equal(live.canon.token, 'sys.color.text-faint');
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
  const schemaFile = path.join(repository, 'engine', 'contracts', 'dispositions.schema.json');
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
