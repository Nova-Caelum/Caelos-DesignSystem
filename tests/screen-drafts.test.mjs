import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogEntries, occurrenceFile, screenDrafts } from '../atelier-engine/lib/screen-drafts.mjs';

const node = (value, metadata) => ({ $value: value, $extensions: { 'app.caelos': metadata } });
const catalog = catalogEntries('token_catalog/01-primitives.tokens.json', {
  base: { size: { 'px-20': node('20px', { lifecycle: 'draft', draftedBy: 'openeasel-gap-repair' }) } },
  sheet: {
    title: node('{base.size.px-20}', { lifecycle: 'draft', draftedBy: 'job-a' }),
    other: node('4px', { lifecycle: 'draft', draftedBy: 'job-b' }),
  },
});

test('screen drafts: the job reaches every draft its own entries reference, down to Tier 0', () => {
  const screen = screenDrafts({ job: { id: 'job-a' }, catalog });
  assert.equal(screen.drafting, true);
  assert.deepEqual(screen.drafts.map(({ id }) => id).sort(), ['base.size.px-20', 'sheet.title']);
});

test('screen drafts: a gap row binding a group reaches the drafts inside it', () => {
  const gapRepair = { gaps: [{ occurrence: 'css:app/a.module.css:3:4', digest: 'd1', bindings: [{ role: 'sheet', tier0: null }] }] };
  const screen = screenDrafts({ job: { id: 'job-c', targets: ['app/a.module.css'] }, catalog, gapRepair });
  assert.deepEqual(screen.drafts.map(({ id }) => id).sort(), ['base.size.px-20', 'sheet.other', 'sheet.title']);
});

test('screen drafts: a job with no own entry and no gap row in its screen depends on no draft', () => {
  const gapRepair = { gaps: [{ occurrence: 'css:app/b.module.css:3:4', digest: 'd1', bindings: [{ role: 'sheet.other', tier0: null }] }] };
  const screen = screenDrafts({ job: { id: 'job-c', targets: ['app/a.module.css'] }, catalog, gapRepair });
  assert.equal(screen.drafting, false);
  assert.deepEqual(screen.drafts, []);
  assert.equal(occurrenceFile('css:components/chat/files-sheet.module.css:226:356'), 'components/chat/files-sheet.module.css');
});
