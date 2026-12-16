// Classify reads the job's platform and compares measured values against that
// platform's catalog values only. A job with no declared platform is refused, and so
// is a catalog value with no declared platform: unknown is never shared (AGENTS.md).
// The fixture catalog declares shared on its top-level groups.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { classify } from '../atelier-engine/steps/classify.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/classify', import.meta.url));

function makeJob(t, job) {
  const folder = mkdtempSync(path.join(tmpdir(), 'engine-classify-platform-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(path.join(fixtures, 'match.json'), path.join(folder, 'match.json'));
  cpSync(path.join(fixtures, 'observed.fixture'), path.join(folder, 'observed.json'));
  cpSync(path.join(fixtures, 'catalog'), path.join(folder, 'catalog'), { recursive: true });
  if (job) writeFileSync(path.join(folder, 'job.json'), `${JSON.stringify(job)}\n`);
  return folder;
}

// The send button's canon colour, sys.color.action-blue, declared for one platform.
function declareSendColour(folder, platform) {
  const file = path.join(folder, 'catalog', '00-foundations.json');
  const catalog = JSON.parse(readFileSync(file, 'utf8'));
  catalog.sys.color['action-blue'].$extensions = { 'app.caelos': { platform } };
  writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
}

// Remove the shared declaration the fixture states on its theme roles.
function undeclareRoles(folder) {
  const file = path.join(folder, 'catalog', '00-foundations.json');
  const catalog = JSON.parse(readFileSync(file, 'utf8'));
  delete catalog.sys.$extensions;
  writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
}

const dispositionsSchema = parseJsonSchema(readFileSync(new URL('../atelier-engine/contracts/dispositions.schema.json', import.meta.url), 'utf8'),
  'dispositions.schema.json');

const send = (dispositions) => dispositions.rows.find((row) => (
  row.need === 'send-message-button' && row.state === 'draft' && row.property === 'background-color'));

test('a job with no declared platform is refused with why and what to set', (t) => {
  for (const job of [null, { id: 'no-platform', chain: 'apply' }]) {
    const jobFolder = makeJob(t, job);
    assert.throws(() => classify({ jobFolder, catalogDirectory: path.join(jobFolder, 'catalog') }),
      /job\.json declares no platform\. Mobile and desktop use different catalog values, so the engine never guesses: add "platform": "mobile", "desktop" or "shared" to job\.json/);
  }
  const jobFolder = makeJob(t, { id: 'tablet', platform: 'tablet' });
  assert.throws(() => classify({ jobFolder, catalogDirectory: path.join(jobFolder, 'catalog') }),
    /job\.json platform "tablet" is not mobile, desktop or shared/);
});

test('a mobile job never applies a value declared for desktop; a desktop job still does', (t) => {
  const desktop = makeJob(t, { platform: 'desktop' });
  declareSendColour(desktop, 'desktop');
  const onDesktop = classify({ jobFolder: desktop, catalogDirectory: path.join(desktop, 'catalog') });
  assert.equal(send(onDesktop).outcome, 'apply');
  assert.equal(send(onDesktop).canon.token, 'sys.color.action-blue');

  const mobile = makeJob(t, { platform: 'mobile' });
  declareSendColour(mobile, 'desktop');
  const onMobile = classify({ jobFolder: mobile, catalogDirectory: path.join(mobile, 'catalog') });
  assert.equal(send(onMobile).canon, undefined);
  assert.ok(!send(onMobile).tokens.includes('sys.color.action-blue'));
  assert.ok(['tokenize', 'fill'].includes(send(onMobile).outcome));
  assert.deepEqual(onMobile.catalogGaps.find(({ need }) => need === 'send-message-button'), {
    need: 'send-message-button', role: 'toolbar.sendFill', figmaName: 'composer/send-fill',
    platform: 'desktop', token: 'sys.color.action-blue',
  });
  assert.doesNotThrow(() => validateJsonOutput(path.join(mobile, 'dispositions.json'), dispositionsSchema, 'dispositions.schema.json'));
});

test('a shared value serves every platform', (t) => {
  for (const platform of ['mobile', 'desktop']) {
    const job = makeJob(t, { platform });
    declareSendColour(job, 'shared');
    const result = classify({ jobFolder: job, catalogDirectory: path.join(job, 'catalog') });
    assert.equal(send(result).outcome, 'apply', platform);
  }
});

test('a value with no declared platform serves no job: it is refused with the declaration to add, and listed', (t) => {
  for (const platform of ['mobile', 'desktop']) {
    const job = makeJob(t, { platform });
    undeclareRoles(job);
    const result = classify({ jobFolder: job, catalogDirectory: path.join(job, 'catalog') });
    assert.equal(send(result).canon, undefined, platform);
    assert.ok(!send(result).tokens.includes('sys.color.action-blue'), platform);
    assert.ok(['tokenize', 'fill'].includes(send(result).outcome), platform);
    const gap = result.catalogGaps.find(({ need }) => need === 'send-message-button');
    assert.deepEqual(gap, {
      need: 'send-message-button', role: 'toolbar.sendFill', figmaName: 'composer/send-fill', token: 'sys.color.action-blue',
      declare: 'sys.color.action-blue has no platform: declare "platform" (mobile, desktop or shared) in its $extensions["app.caelos"] or on an entry above it',
    });
    assert.ok(result.unknownPlatform.some(({ token }) => token.startsWith('sys.color.')), platform);
    assert.doesNotThrow(() => validateJsonOutput(path.join(job, 'dispositions.json'), dispositionsSchema, 'dispositions.schema.json'));
  }
});

// The type size scale's desktop roles (label 14) declare desktop; the mobile profile
// declares its own (mobile-label 16). A 14px label measured on a mobile screen must
// not be applied as the desktop label role.
function addTypeScale(folder) {
  const foundations = path.join(folder, 'catalog', '00-foundations.json');
  const catalog = JSON.parse(readFileSync(foundations, 'utf8'));
  catalog.base.type = { size: { 'px-14': { $type: 'dimension', $value: '14px' } } };
  writeFileSync(foundations, `${JSON.stringify(catalog, null, 2)}\n`);
  writeFileSync(path.join(folder, 'catalog', '01-primitives.json'), `${JSON.stringify({
    primitives: { shared: { typography: { size: { label: {
      $type: 'dimension', $value: '{base.type.size.px-14}', $extensions: { 'app.caelos': { platform: 'desktop' } },
    } } } } },
  }, null, 2)}\n`);
  const observedFile = path.join(folder, 'observed.json');
  const observed = JSON.parse(readFileSync(observedFile, 'utf8'));
  // The measured size is the catalog's own 14px value, read back from the fixture.
  observed.needs['plain-tonal-button'].states.rest.style['font-size'] = catalog.base.type.size['px-14'].$value;
  writeFileSync(observedFile, `${JSON.stringify(observed)}\n`);
}

const labelSize = (dispositions) => dispositions.rows.find((row) => (
  row.need === 'plain-tonal-button' && row.state === 'rest' && row.property === 'font-size'));

test('a mobile job never applies a desktop type-scale role; a desktop job still matches it', (t) => {
  const desktop = makeJob(t, { platform: 'desktop' });
  addTypeScale(desktop);
  const onDesktop = classify({ jobFolder: desktop, catalogDirectory: path.join(desktop, 'catalog') });
  assert.ok(labelSize(onDesktop).tokens.includes('primitives.shared.typography.size.label'));

  const mobile = makeJob(t, { platform: 'mobile' });
  addTypeScale(mobile);
  const onMobile = classify({ jobFolder: mobile, catalogDirectory: path.join(mobile, 'catalog') });
  assert.ok(!labelSize(onMobile).tokens.includes('primitives.shared.typography.size.label'));
  assert.ok(labelSize(onMobile).tokens.includes('base.type.size.px-14'), 'the shared raw value still matches');
});

// Real shapes (Build Gospel rule 9): the real catalog, not a fixture copy. The composer's
// role links have desktop-staging evidence only, so they declare no platform: a mobile
// job lists each one with the declaration to add and applies none of their values.
test('a mobile job on the real catalog lists the composer\'s undeclared links and applies none of their values', (t) => {
  const folder = makeJob(t, { platform: 'mobile' });
  const result = classify({ jobFolder: folder });
  const listed = new Map(result.unknownPlatform.map(({ token, declare }) => [token, declare]));
  for (const token of ['units.chat.composer-root.send-fill', 'units.chat.composer-root.disabled']) {
    assert.match(listed.get(token) ?? '', new RegExp(`^${token.replaceAll('.', '\\.')} has no platform: declare "platform"`), token);
  }
  for (const row of result.rows.filter(({ need }) => ['send-message-button', 'live-conversation-button'].includes(need))) {
    assert.equal(row.canon, undefined, `${row.need} ${row.property}`);
    assert.ok(!['apply', 'match'].includes(row.outcome), `${row.need} ${row.property}`);
  }
});
