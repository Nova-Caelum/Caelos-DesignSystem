import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { VALUE_KINDS, draftRepairs, readRepairs, repairHosts } from '../atelier-engine/lib/openeasel-project.mjs';
import { createLiveGuide } from '../atelier-engine/adapters/guide-pydantic.mjs';
import { runGapRepair } from '../scripts/gap-repair.mjs';
import { recount } from '../scripts/gap-repair-recount.mjs';

const at = '2026-12-15T12:00:00Z';
const raw = (type, value, extra = {}) => ({ $type: type, $value: value, $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon', ...extra } } });
const px = value => ({ value, unit: 'px' });
const entry = (record, children = {}) => ({ $extensions: { 'app.caelos': { lifecycle: 'promoted', ...record } }, ...children });

function fixtureTiers() {
  return {
    '00-foundations.tokens.json': { base: {
      color: { chrome: raw('color', { colorSpace: 'srgb', components: [0.0627, 0.0588, 0.1098] }) },
      space: { 'px-0': raw('dimension', px(0)), 'px-12': raw('dimension', px(12)) },
      size: { 'px-20': raw('dimension', px(20)) },
      radius: { md: raw('dimension', px(12)) },
      opacity: { 'fraction-0-5': raw('number', 0.5) },
      type: { size: { 'px-16': raw('dimension', px(16)), 'px-20': raw('dimension', px(20)) } },
      motion: { duration: { 'ms-220': raw('duration', { value: 220, unit: 'ms' }) } },
    } },
    '00-semantic.dark.tokens.json': { sys: { color: { chrome: raw('color', '{base.color.chrome}') } } },
    '01-primitives.tokens.json': { primitives: { shared: {
      surface: entry({ status: 'canon', kind: 'surface' }, { layer: { chrome: raw('color', '{sys.color.chrome}') } }),
      typography: entry({ status: 'partial' }, { size: { body: raw('dimension', '{base.type.size.px-16}') } }),
      rhythm: entry({ status: 'canon', kind: 'rhythm' }),
      spacing: entry({ status: 'canon' }),
    } } },
    '03-overlays.tokens.json': { overlays: { shared: { sheet: entry({ status: 'open' }) } } },
  };
}

const record = (valueKind, extra = {}) => ({
  lifecycle: 'draft', status: 'draft', gapFill: 'reference', platform: 'mobile', valueKind,
  draftedBy: 'openeasel-gap-repair', draftedAt: at, gaps: ['a'.repeat(64)], ...extra,
});
const role = (id, path, type, target, valueKind, extra) => ({ id, path, token: { $type: type, $value: `{${target}}` }, record: record(valueKind, extra) });
// A Tier 0 draft carries the fields every Tier 0 token carries.
const raw0 = (id, path, type, value, valueKind, extra) => ({ id, path, token: { $type: type, $value: value }, record: record(valueKind, {
  family: path.split('.').slice(0, -1).join('.'), figmaName: path.slice(5).replaceAll('.', '/'), formerPaths: [], decision: 'Pending sign-off', ...extra }) });

test('hosts are the tier 1 entries that can hold children without a new kind', () => {
  const hosts = repairHosts(fixtureTiers());
  assert.deepEqual([...hosts.keys()].sort(), ['primitives.shared.rhythm', 'primitives.shared.surface', 'primitives.shared.typography']);
  assert.deepEqual(VALUE_KINDS, ['colour', 'spacing', 'radius', 'type', 'shadow', 'motion']);
});

test('a duplicate is refused: same path, or the same value for the same use in one host', () => {
  const tiers = fixtureTiers();
  const { written, refused } = draftRepairs(tiers, [
    role('path', 'primitives.shared.surface.layer.chrome', 'color', 'sys.color.chrome', 'colour'),
    role('value', 'primitives.shared.surface.sheet.fill', 'color', 'sys.color.chrome', 'colour'),
    raw0('raw', 'base.radius.px-12', 'dimension', px(12), 'radius'),
  ]);
  assert.deepEqual(written, []);
  assert.deepEqual(refused.map(r => r.id), ['raw', 'path', 'value']);
  assert.match(refused.find(r => r.id === 'value').reason, /duplicate of primitives\.shared\.surface\.layer\.chrome; reuse it/);
  assert.match(refused.find(r => r.id === 'raw').reason, /duplicate value; reuse base\.radius\.md/);
});

test('a wrong tier is refused: above tier 1, an unruled host, or a wrapper around a role', () => {
  const tiers = fixtureTiers();
  const { written, refused } = draftRepairs(tiers, [
    role('tier3', 'overlays.shared.sheet.radius', 'dimension', 'base.radius.md', 'radius'),
    role('nokind', 'primitives.shared.spacing.sheet.inset', 'dimension', 'base.space.px-12', 'spacing'),
    role('wrapper', 'primitives.shared.surface.sheet.fill', 'color', 'primitives.shared.surface.layer.chrome', 'colour'),
    role('type', 'primitives.shared.surface.sheet.radius', 'number', 'base.radius.md', 'radius'),
    role('held', 'primitives.shared.rhythm.sheet.gap', 'dimension', 'base.space.px-12', 'spacing'),
    role('pending', 'primitives.shared.surface.sheet.inner', 'dimension', 'primitives.shared.rhythm.sheet.gap', 'spacing'),
  ]);
  assert.deepEqual(written.map(w => w.id), ['held']);
  for (const r of refused) assert.match(r.reason, /^wrong tier|^wrong type/, r.id);
  assert.match(refused.find(r => r.id === 'pending').reason, /reuse primitives\.shared\.rhythm\.sheet\.gap/);
  assert.match(refused.find(r => r.id === 'wrapper').reason, /reuse primitives\.shared\.surface\.layer\.chrome/);
});

test('a Tier 0 draft without the fields every Tier 0 token carries is refused', () => {
  const { written, refused } = draftRepairs(fixtureTiers(), [
    { id: 'bare', path: 'base.radius.px-44', token: { $type: 'dimension', $value: px(44) }, record: record('radius', { family: 'base.radius' }) },
    raw0('family', 'base.radius.px-46', 'dimension', px(46), 'radius', { family: 'base.size' }),
    raw0('whole', 'base.radius.px-48', 'dimension', px(48), 'radius'),
  ]);
  assert.deepEqual(written.map(w => w.id), ['whole']);
  for (const r of refused) assert.match(r.reason, /^schema: a Tier 0 draft carries family, figmaName, formerPaths and decision/, r.id);
});

test('a placeholder set missing a kind is refused as a whole', () => {
  const tiers = fixtureTiers();
  const member = (kind, path, type, target) => role(`set-${kind}`, path, type, target, kind,
    { lifecycle: 'placeholder', gapFill: 'placeholder', placeholderSet: 'sheet-dialog' });
  const drafts = [
    member('colour', 'primitives.shared.surface.placeholder.fill', 'color', 'sys.color.chrome'),
    member('spacing', 'primitives.shared.rhythm.placeholder.inset', 'dimension', 'base.space.px-12'),
    member('radius', 'primitives.shared.surface.placeholder.radius', 'dimension', 'base.radius.md'),
    member('type', 'primitives.shared.typography.placeholder.size', 'dimension', 'base.type.size.px-16'),
    member('shadow', 'primitives.shared.surface.placeholder.shadow-alpha', 'number', 'base.opacity.fraction-0-5'),
  ];
  const missing = draftRepairs(tiers, drafts);
  assert.deepEqual(missing.written, []);
  assert.equal(missing.refused.length, 5);
  for (const r of missing.refused) assert.match(r.reason, /placeholder set sheet-dialog is missing motion/);
  const whole = draftRepairs(tiers, [...drafts, member('motion', 'primitives.shared.rhythm.placeholder.enter', 'duration', 'base.motion.duration.ms-220')]);
  assert.equal(whole.written.length, 6);
  assert.equal(readRepairs(whole.tiers, whole.written).every(r => r.readBack), true);
});

test('many drafts land at once across every value kind and read back', () => {
  const tiers = fixtureTiers();
  const drafts = [
    raw0('r44', 'base.radius.px-44', 'dimension', px(44), 'radius'),
    role('fill', 'primitives.shared.surface.sheet.fill-alpha', 'number', 'base.opacity.fraction-0-5', 'colour'),
    role('inset', 'primitives.shared.rhythm.sheet.list-gap', 'dimension', 'base.space.px-12', 'spacing'),
    role('radius', 'primitives.shared.surface.sheet.radius', 'dimension', 'base.radius.px-44', 'radius'),
    role('type', 'primitives.shared.typography.size.sheet-label', 'dimension', 'base.type.size.px-20', 'type'),
    role('shadow', 'primitives.shared.surface.sheet.shadow-offset', 'dimension', 'base.space.px-12', 'shadow'),
    role('motion', 'primitives.shared.rhythm.sheet.enter', 'duration', 'base.motion.duration.ms-220', 'motion'),
  ];
  const before = JSON.stringify(tiers);
  const result = draftRepairs(tiers, drafts);
  assert.equal(JSON.stringify(tiers), before, 'the input tiers stay unchanged');
  assert.deepEqual(result.refused, []);
  assert.deepEqual(result.written.map(w => w.id), drafts.map(d => d.id));
  const back = readRepairs(result.tiers, result.written);
  assert.equal(back.length, 7);
  assert.equal(back.every(r => r.readBack), true);
  const radius = result.tiers['01-primitives.tokens.json'].primitives.shared.surface.sheet.radius;
  assert.equal(radius.$value, '{base.radius.px-44}');
  assert.equal(radius.$extensions['app.caelos'].lifecycle, 'draft');
});

// Fixture gaps: by default one sheet border-radius whose screen value is the
// existing base.radius.md. Each entry is [property, value, part].
function fixtureRecords(rows = [['border-radius', 'var(--base-radius-md)', 'dialog']]) {
  const declarations = rows.map(([property, value], n) => ({ occurrence: `css:components/chat/sheet.module.css:${n}:40`, property, value, raw: `${property}: ${value}` }));
  return {
    scopes: { scopes: [{ frame: { platform: 'mobile', declarations } }] },
    predictions: [{ results: declarations.map(({ occurrence, property }, n) => ({ occurrence,
      assignment: { component: 'Sheet', target: rows[n][2], role: 'shape', property, platform: 'mobile', aliases: [] } })) }],
  };
}

function catalogDir(tiers) {
  const root = mkdtempSync(join(tmpdir(), 'gap-repair-'));
  mkdirSync(join(root, 'token_catalog'));
  for (const [file, value] of Object.entries(tiers)) writeFileSync(join(root, 'token_catalog', file), JSON.stringify(value, null, 2) + '\n');
  return root;
}

const hosts = { colour: 'primitives.shared.surface', radius: 'primitives.shared.surface', shadow: 'primitives.shared.surface',
  type: 'primitives.shared.typography', spacing: 'primitives.shared.rhythm', motion: 'primitives.shared.rhythm', icon: 'primitives.shared.surface' };

test('a gap yields a verified draft, not a deferral alone', async () => {
  const root = catalogDir(fixtureTiers());
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  const guide = { async propose(batch) {
    return { proposals: batch.map(gap => ({ gap: gap.gap, owner: 'overlays.shared.sheet', part: gap.part,
      bindings: gap.ingredients.map((_, index) => ({ ingredient: index, role: 'sheet-corner' })) })),
    usage: { model: 'scripted', input_tokens: 0, output_tokens: 0, cost_usd: 0 } };
  } };
  const run = await runGapRepair({ checkout: root, records: fixtureRecords(), hosts, guide, out, now: at });
  assert.equal(run.status, 'complete');
  assert.equal(run.signoff.gaps.length, 1);
  const [gap] = run.signoff.gaps;
  assert.equal(gap.fill, 'reference');
  assert.equal(gap.bindings[0].role, 'primitives.shared.surface.sheet.sheet-corner');
  assert.equal(run.drafts.proposed, 1);
  assert.equal(run.drafts.readBack, 1);
  const written = JSON.parse(readFileSync(join(root, 'token_catalog/01-primitives.tokens.json'), 'utf8'));
  assert.equal(written.primitives.shared.surface.sheet['sheet-corner'].$value, '{base.radius.md}');
  assert.ok(existsSync(join(root, 'token_catalog/gap-repair.signoff.json')));
  const count = recount({ checkout: root, records: fixtureRecords() });
  assert.deepEqual([count.drafts_proposed, count.drafts_read_back, count.gaps_not_listed_at_signoff, count.duplicate_tokens,
    count.entries_not_marked, count.owned], [1, 1, 0, 0, 0, 1]);
  const late = fixtureRecords([['border-radius', 'var(--base-radius-md)', 'dialog'], ['border-radius', 'var(--base-radius-md)', 'grabber']]);
  assert.equal(recount({ checkout: root, records: late }).gaps_not_listed_at_signoff, 1, 'a gap the sign-off never listed is counted');
});

test('a gap with no reference value gets a complete marked placeholder set, which never counts as owned', async () => {
  const root = catalogDir(fixtureTiers());
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  const records = fixtureRecords([['background', 'var(--sheet-mystery)', 'dialog']]);
  const run = await runGapRepair({ checkout: root, records, hosts, guide: null, out, now: at });
  const [gap] = run.signoff.gaps;
  assert.equal(gap.fill, 'placeholder');
  assert.deepEqual(gap.bindings.map(b => b.use).sort(), [...VALUE_KINDS].sort());
  assert.equal(run.drafts.readBack, VALUE_KINDS.length);
  const count = recount({ checkout: root, records });
  assert.deepEqual([count.placeholder_sets, count.placeholder_sets_missing_a_kind, count.entries_not_marked, count.owned], [1, 0, 0, 0]);
});

test('a draft the repository checks name is withdrawn, its gap listed with their reason, and its orphaned Tier 0 value with it', async () => {
  const root = catalogDir(fixtureTiers());
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  const records = fixtureRecords([['border-radius', 'var(--base-radius-md)', 'dialog'], ['border-radius', '44px', 'grabber']]);
  const checks = [];
  const installCheck = (checkout, drafts) => {
    checks.push([...drafts]);
    const role = drafts.find(p => p.endsWith('grabber-border-radius'));
    return role ? { ok: false, failures: ['build:viewer'], vetoes: new Map([[role, 'the viewer has no Figma family for it']]) } : { ok: true, failures: [], vetoes: new Map() };
  };
  const run = await runGapRepair({ checkout: root, records, hosts, guide: null, out, now: at, installCheck });
  assert.equal(checks.length, 2, 'the checks run again after a withdrawal');
  const grabber = run.signoff.gaps.find(g => g.part === 'grabber');
  assert.equal(grabber.fill, 'refused');
  assert.match(grabber.reason, /the viewer has no Figma family for it/);
  assert.deepEqual(run.signoff.drafts, ['primitives.shared.surface.sheet.dialog-border-radius']);
  assert.equal(run.installed.ok, true);
  const foundations = JSON.parse(readFileSync(join(root, 'token_catalog/00-foundations.tokens.json'), 'utf8'));
  assert.equal(foundations.base.radius['px-44'], undefined, 'a Tier 0 draft left with no role is withdrawn too');
  assert.equal(recount({ checkout: root, records }).drafts_read_back, 1);
});

test('the guide stops once cumulative spend passes the cap, and the run still completes', async () => {
  const root = catalogDir(fixtureTiers());
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  const records = fixtureRecords(['dialog', 'grabber', 'handle'].map(part => ['border-radius', 'var(--base-radius-md)', part]));
  let calls = 0;
  const guide = { async propose(batch) {
    calls++;
    return { proposals: [], usage: { model: 'scripted', cost_usd: 3 } };
  } };
  const run = await runGapRepair({ checkout: root, records, hosts, guide, out, now: at, cap: 5 });
  assert.equal(run.status, 'complete');
  assert.equal(calls, 2, 'no call is made once spend has passed the cap');
  assert.equal(run.signoff.flags.at(-1).flag, 'spend-cap');
  assert.equal(JSON.parse(readFileSync(join(out, 'GUIDE_FLAG.json'), 'utf8')).flag, 'spend-cap');
  assert.equal(run.signoff.gaps.length, 3);
});

for (const [name, script] of [['dies', "process.kill(process.pid,'SIGKILL')"], ['times out', 'setInterval(()=>{},1000)']]) {
  test(`guide killed: when the guide ${name}, a visible flag is written and the run still completes`, async () => {
    const root = catalogDir(fixtureTiers());
    const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
    const guide = createLiveGuide({ command: process.execPath, args: ['-e', script], timeout: 500, env: {} });
    const run = await runGapRepair({ checkout: root, records: fixtureRecords(), hosts, guide, out, now: at });
    assert.equal(run.status, 'complete');
    const flag = JSON.parse(readFileSync(join(out, 'GUIDE_FLAG.json'), 'utf8'));
    assert.equal(flag.flag, 'guide-unavailable');
    assert.equal(flag.model, 'qwen/qwen4-max');
    assert.equal(run.signoff.gaps.length, 1);
    assert.equal(run.signoff.gaps[0].proposedBy, 'engine-fallback');
    assert.equal(run.signoff.flags[0].flag, 'guide-unavailable');
    assert.equal(run.drafts.proposed, run.drafts.readBack);
  });
}
