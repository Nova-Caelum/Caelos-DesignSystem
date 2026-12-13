import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { convert } from '../../atelier-engine/lib/openeasel-convert.mjs';
import { preview } from '../../atelier-engine/lib/openeasel-generate.mjs';
import { baseline, observe, pinned } from '../fixtures/openeasel.mjs';

const file = process.env.OPENEASEL_PRACTICE;
test('public source through review-only projection keeps the observed event identity', { skip: !file }, async () => {
  const [source, , css] = JSON.parse(readFileSync(file, 'utf8'));
  pinned(source, baseline.blob);
  pinned(css, baseline.cssBlob);
  const input = { source, css, catalog: {}, revision: baseline.revision, region: { id: 'actions', offset: source.indexOf('<nav') } };
  const result = convert(input);
  assert.notEqual(result.status, 'clean');
  assert.ok(result.gaps.includes('styles'));
  assert.notEqual(result.sourceAudit.status, 'clean');
  assert.deepEqual(result.evidence.filter(row => row.kind === 'activate'),
    [{ node: 'n2', kind: 'activate', start: 328, end: 361 }]);
  const output = preview({ ir: JSON.parse(JSON.stringify(result.ir)), catalog: input.catalog });
  assert.deepEqual(output.audit, result.irAudit);
  assert.equal(output.status, 'incomplete');
  const generated = output.js + '\nconst Subject = Practice;';
  const actual = await observe(generated);
  const fault = await observe(generated.replace('onSelect(item.id)', 'onSelect(items[1].id)'));
  assert.deepEqual(actual.frames, baseline.result.frames);
  assert.deepEqual(fault.frames[1].click, ['a']);
  assert.notDeepEqual(fault.frames, actual.frames);
  console.log(JSON.stringify({ result, actual, fault }));
});
