import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { VALUE_KINDS, draftRepairs, readRepairs, repairHosts } from '../atelier-engine/lib/openeasel-project.mjs';
import { createLiveGuide } from '../atelier-engine/adapters/guide-pydantic.mjs';
import { repoInstallCheck, runGapRepair } from '../scripts/gap-repair.mjs';
import { recount } from '../scripts/gap-repair-recount.mjs';

const at = '2026-12-15T12:00:00Z';
const raw = (type, value, extra = {}) => ({ $type: type, $value: value, $extensions: { 'app.caelos': { lifecycle: 'promoted', status: 'canon', ...extra } } });
const px = value => ({ value, unit: 'px' });
const entry = (record, children = {}) => ({ $extensions: { 'app.caelos': { lifecycle: 'promoted', ...record } }, ...children });

// The fixture declares shared on each top-level group: a value's platform comes only
// from a declaration (CLS-177), never from a path segment such as `shared`.
function fixtureTiers() {
  const declared = tiers => Object.fromEntries(Object.entries(tiers).map(([file, tree]) => [file,
    Object.fromEntries(Object.entries(tree).map(([key, group]) => [key, { $extensions: { 'app.caelos': { platform: 'shared' } }, ...group }]))]));
  return declared({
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
      // The type scale's body role is the desktop scale, declared as the catalog declares it.
      typography: entry({ status: 'partial' }, { size: { body: raw('dimension', '{base.type.size.px-16}', { platform: 'desktop' }) } }),
      rhythm: entry({ status: 'canon', kind: 'rhythm' }),
      spacing: entry({ status: 'canon' }),
    } } },
    '03-overlays.tokens.json': { overlays: { shared: { sheet: entry({ status: 'open' }) } } },
  });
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

test('a held value with no platform is refused as a duplicate that names the declaration to add', () => {
  const tiers = fixtureTiers();
  delete tiers['01-primitives.tokens.json'].primitives.$extensions;
  const { written, refused } = draftRepairs(tiers, [
    role('value', 'primitives.shared.surface.sheet.fill', 'color', 'sys.color.chrome', 'colour'),
  ]);
  assert.deepEqual(written, []);
  assert.equal(refused[0].reason, 'duplicate of primitives.shared.surface.layer.chrome; primitives.shared.surface.layer.chrome has no platform: ' +
    'declare "platform" (mobile, desktop or shared) in its $extensions["app.caelos"] or on an entry above it, then reuse it');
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
// existing base.radius.md. Each entry is [property, value, part, aliases?], where
// aliases are the screen's own custom properties the value reads ({ name, value }).
function fixtureRecords(rows = [['border-radius', 'var(--base-radius-md)', 'dialog']]) {
  const declarations = rows.map(([property, value], n) => ({ occurrence: `css:components/chat/sheet.module.css:${n}:40`, property, value, raw: `${property}: ${value}` }));
  return {
    scopes: { scopes: [{ frame: { platform: 'mobile', declarations } }] },
    predictions: [{ results: declarations.map(({ occurrence, property }, n) => ({ occurrence,
      assignment: { component: 'Sheet', target: rows[n][2], role: 'shape', property, platform: 'mobile', aliases: rows[n][3] ?? [] } })) }],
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

test('a draft the repository checks name is withdrawn with its orphaned Tier 0 value, and its gap falls to the nearest entry, flagged', async () => {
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
  assert.equal(grabber.fill, 'nearest', 'a withdrawn draft falls to the nearest existing entry, flagged (K15)');
  assert.match(grabber.reason, /the viewer has no Figma family for it/);
  assert.deepEqual(grabber.bindings.map(b => [b.action, b.role]), [['nearest', 'base.radius.md']]);
  assert.equal(grabber.owned, false);
  assert.equal(run.status, 'complete');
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

// S2 review (PR #195): a guide reply that names another model is refused with
// the visible flag, and the run falls back to the engine's own names. The
// worker below is a stand-in: no live call is made.
test('guide on the wrong model: a reply naming another model is refused with the visible flag', async () => {
  const root = catalogDir(fixtureTiers());
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  const worker = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const {gaps}=JSON.parse(JSON.parse(s).prompt);"
    + "process.stdout.write(JSON.stringify({proposals:gaps.map(g=>({gap:g.gap,owner:'overlays.shared.sheet',part:g.part,"
    + "bindings:g.ingredients.map((_,i)=>({ingredient:i,role:'sheet-corner'}))})),"
    + "usage:{model:'qwen/qwen3-max',input_tokens:1,output_tokens:1,cost_usd:0}}))})";
  const guide = createLiveGuide({ command: process.execPath, args: ['-e', worker], timeout: 5000, env: {} });
  const run = await runGapRepair({ checkout: root, records: fixtureRecords(), hosts, guide, out, now: at });
  const flag = JSON.parse(readFileSync(join(out, 'GUIDE_FLAG.json'), 'utf8'));
  assert.deepEqual([flag.flag, flag.model, flag.detail], ['guide-unavailable', 'qwen/qwen4-max', 'off-contract reply']);
  assert.equal(run.signoff.gaps[0].proposedBy, 'engine-fallback');
  assert.notEqual(run.signoff.gaps[0].bindings[0].role, 'primitives.shared.surface.sheet.sheet-corner', 'the wrong-model proposal is not used');
  const calls = readFileSync(join(out, 'guide-calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(calls.map(({ error }) => error), ['off-contract reply'], 'the worker answered once and its reply was refused');
});

// S2 review (PR #195): the repository's own build checks never receive a
// credential. Each check below reports only whether the variable is set.
test('the repository checks after a write run without credential variables', (t) => {
  const root = catalogDir(fixtureTiers());
  const report = join(root, 'env-report.jsonl');
  const probe = (check) => "import { appendFileSync } from 'node:fs';\n"
    + `appendFileSync(${JSON.stringify(report)}, JSON.stringify({ check: ${check}, keySet: 'OPENROUTER_API_KEY' in process.env, `
    + "tokenSet: 'GITHUB_TOKEN' in process.env, pathSet: Boolean(process.env.PATH) }) + '\\n');\n";
  writeFileSync(join(root, 'probe.mjs'), probe('process.argv[2]'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'env-fixture', private: true, scripts: {
    'build:tokens': 'node probe.mjs build:tokens', 'build:lock': 'node probe.mjs build:lock',
  } }));
  mkdirSync(join(root, 'generated'));
  writeFileSync(join(root, 'generated/tokens.css'), ':root {}\n');
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts/check-recipes.mjs'), probe("'check:recipes'"));
  mkdirSync(join(root, 'viewer'));
  writeFileSync(join(root, 'viewer/build.mjs'), probe("'build:viewer'"));
  const saved = { key: process.env.OPENROUTER_API_KEY, token: process.env.GITHUB_TOKEN };
  process.env.OPENROUTER_API_KEY = 'fixture-not-a-key';
  process.env.GITHUB_TOKEN = 'fixture-not-a-token';
  t.after(() => {
    for (const [name, value] of [['OPENROUTER_API_KEY', saved.key], ['GITHUB_TOKEN', saved.token]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const verdict = repoInstallCheck(root, []);
  assert.deepEqual(verdict.failures, []);
  const rows = readFileSync(report, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.map(({ check }) => check), ['build:tokens', 'build:lock', 'check:recipes', 'build:viewer']);
  for (const row of rows) {
    assert.equal(row.keySet, false, `${row.check} must not see OPENROUTER_API_KEY`);
    assert.equal(row.tokenSet, false, `${row.check} must not see GITHUB_TOKEN`);
    assert.equal(row.pathSet, true, `${row.check} keeps PATH`);
  }
});

// Round 2 (2026-12-15 gate ruling): every design value ends in a K15 fill, a
// direct reference to canon counts as owned, and a mobile size never binds to a
// desktop-named role.
const runIn = async (tiers, records, extra = {}) => {
  const root = catalogDir(tiers);
  const out = mkdtempSync(join(tmpdir(), 'gap-repair-run-'));
  return { root, out, run: await runGapRepair({ checkout: root, records, hosts, guide: null, out, now: at, ...extra }) };
};

test('a gap with no legal final fill ends the run incomplete, and the recount counts every non-K15 fill', async () => {
  const records = fixtureRecords([['background', 'var(--sheet-mystery)', 'dialog']]);
  const { root, run } = await runIn(fixtureTiers(), records, { hosts: { ...hosts, motion: null } });
  assert.equal(run.signoff.gaps[0].fill, 'placeholder-refused');
  assert.equal(run.status, 'incomplete');
  assert.deepEqual(run.signoff.flags.filter(f => f.flag === 'k15-unfilled').map(f => f.detail), ['1 design value has no draft, nearest entry or placeholder']);
  assert.equal(recount({ checkout: root, records }).fills_outside_k15, 1);
  const file = join(root, 'token_catalog/gap-repair.signoff.json');
  const signoff = JSON.parse(readFileSync(file, 'utf8'));
  for (const fill of ['no-home', 'refused', 'not-expressible']) {
    writeFileSync(file, JSON.stringify({ ...signoff, gaps: [{ ...signoff.gaps[0], fill }] }));
    assert.equal(recount({ checkout: root, records }).fills_outside_k15, 1, fill);
  }
});

test('a direct reference to an existing canon token counts as owned with no new role; layout leaves the denominator', async () => {
  const records = fixtureRecords([['padding', 'var(--base-space-px-12)', 'list'], ['inset', '0', 'backdrop'], ['display', 'flex', 'list']]);
  const { root, run } = await runIn(fixtureTiers(), records, { hosts: { ...hosts, spacing: null, motion: null } });
  assert.equal(run.status, 'complete');
  assert.deepEqual(run.signoff.gaps.map(g => [g.fill, g.bindings.map(b => [b.action, b.role])]),
    [['canon', [['direct', 'base.space.px-12']]], ['canon', [['direct', 'base.space.px-0']]], ['excluded-layout', []]]);
  assert.equal(run.drafts.planned, 0);
  const count = recount({ checkout: root, records });
  assert.deepEqual([count.records, count.denominator, count.owned, count.owned_strict, count.owned_required, count.fills_outside_k15],
    [3, 2, 2, 1, 41, 0], 'the literal 0 is an exact canon match, outside the strict count');
  assert.deepEqual(count.excluded_layout.map(g => [g.property, g.reason]), [['display', 'structural; owned by the generator\'s templates; listed at sign-off']]);
});

test('a mobile size never binds to a desktop-named role: the writer drafts a mobile role from the real value', async () => {
  const label = [{ name: '--app-type-label', value: 'var(--base-type-size-px-16)' }];
  const records = fixtureRecords([['font-size', 'var(--app-type-label)', 'status-note', label]]);
  const { root, run } = await runIn(fixtureTiers(), records);
  const [gap] = run.signoff.gaps;
  assert.deepEqual([gap.fill, gap.owned, gap.bindings.map(b => [b.action, b.role])],
    ['reference', true, [['draft', 'primitives.shared.typography.size.mobile-label']]]);
  const tiers = JSON.parse(readFileSync(join(root, 'token_catalog/01-primitives.tokens.json'), 'utf8'));
  const drafted = tiers.primitives.shared.typography.size['mobile-label'];
  assert.deepEqual([drafted.$value, drafted.$extensions['app.caelos'].platform], ['{base.type.size.px-16}', 'mobile']);
  assert.equal(recount({ checkout: root, records }).owned, 1);
  const file = join(root, 'token_catalog/gap-repair.signoff.json');
  const signoff = JSON.parse(readFileSync(file, 'utf8'));
  signoff.gaps[0].bindings[0] = { ...signoff.gaps[0].bindings[0], role: 'primitives.shared.typography.size.body', action: 'reuse' };
  writeFileSync(file, JSON.stringify(signoff));
  assert.equal(recount({ checkout: root, records }).owned, 0, 'the desktop-named size.body does not own a mobile value');
  // At the writer: a desktop-named role is no duplicate of a mobile draft; a second mobile role for one value is.
  const mobileLabel = role('label', 'primitives.shared.typography.size.mobile-label', 'dimension', 'base.type.size.px-16', 'type');
  assert.deepEqual(draftRepairs(fixtureTiers(), [mobileLabel]).written.map(w => w.id), ['label']);
  const held = fixtureTiers();
  held['01-primitives.tokens.json'].primitives.shared.typography.size['mobile-label'] = raw('dimension', '{base.type.size.px-16}', { platform: 'mobile' });
  const { refused } = draftRepairs(held, [role('code', 'primitives.shared.typography.size.mobile-code', 'dimension', 'base.type.size.px-16', 'type')]);
  assert.match(refused[0]?.reason ?? '', /duplicate of primitives\.shared\.typography\.size\.mobile-label; reuse it/);
});

test('a shadow is the elevation job: an inexact screen shadow takes the nearest layer shadow, flagged and not owned', async () => {
  const tiers = fixtureTiers();
  const surface = tiers['01-primitives.tokens.json'].primitives.shared.surface;
  surface.$extensions['app.caelos'].layerShadow = { chrome: null, elevated: 'primitives.shared.surface.shadow.elevated', top: 'primitives.shared.surface.shadow.top' };
  const layer = (offset, blur) => ({ 'wide-offset-y': raw('dimension', `{base.space.${offset}}`, { status: 'provisional' }),
    'wide-blur': raw('dimension', `{base.size.${blur}}`, { status: 'provisional' }), 'wide-opacity': raw('number', '{base.opacity.fraction-0-5}', { status: 'provisional' }) });
  tiers['00-foundations.tokens.json'].base.space['px-2'] = raw('dimension', px(2));
  tiers['00-foundations.tokens.json'].base.size['px-4'] = raw('dimension', px(4));
  surface.shadow = { elevated: layer('px-2', 'px-4'), top: layer('px-12', 'px-20') };
  const records = fixtureRecords([['box-shadow', '0 var(--base-space-px-12) 30px color-mix(in srgb, var(--sys-color-chrome) 70%, transparent)', 'dialog']]);
  const { root, run } = await runIn(tiers, records);
  const [gap] = run.signoff.gaps;
  assert.deepEqual([gap.fill, gap.owned, gap.bindings.map(b => [b.action, b.role])], ['nearest', false, [['nearest', 'primitives.shared.surface.shadow.top']]]);
  assert.match(gap.reason, /elevation/);
  assert.equal(run.drafts.planned, 0, 'no new owner of the shadow parts is drafted');
  assert.equal(recount({ checkout: root, records }).owned, 0);
});

test('a value no single token can hold takes the entries it is built from, flagged; a bare viewport share takes the nearest proportion', async () => {
  const tiers = fixtureTiers();
  tiers['00-foundations.tokens.json'].base.ratio = { 'fraction-0-56': raw('number', 0.56), 'fraction-0-95': raw('number', 0.95) };
  const touch = [{ name: '--app-touch-target', value: 'var(--base-size-px-20)' }];
  const records = fixtureRecords([['width', 'min(100%, var(--base-size-px-20))', 'dialog'], ['height', '92dvh', 'dialog'],
    ['min-height', 'calc(var(--app-touch-target) + var(--base-space-px-12))', 'button', touch]]);
  const { root, run } = await runIn(tiers, records);
  assert.equal(run.status, 'complete');
  assert.deepEqual(run.signoff.gaps.map(g => [g.fill, g.owned, g.bindings.map(b => [b.action, b.role])]), [
    ['nearest', false, [['nearest', 'base.size.px-20']]],
    ['nearest', false, [['nearest', 'base.ratio.fraction-0-95']]],
    ['nearest', false, [['nearest', 'base.size.px-20'], ['nearest', 'base.space.px-12']]],
  ]);
  for (const gap of run.signoff.gaps) assert.match(gap.reason, /Daniel decides/);
  const count = recount({ checkout: root, records });
  assert.deepEqual([count.owned, count.fills_outside_k15, count.fills.nearest], [0, 0, 3]);
});

test('a screen custom property with no assigned part is named after itself, so it never ends unassigned when the guide is down', async () => {
  const records = fixtureRecords([['--sheet-edge-tint', 'var(--sys-color-chrome)', null]]);
  const { run } = await runIn(fixtureTiers(), records);
  const [gap] = run.signoff.gaps;
  assert.deepEqual([gap.part, gap.fill, gap.proposedBy], ['edge-tint', 'canon', 'engine-fallback']);
  assert.equal(run.status, 'complete');
});

test('the writer never reuses a held role with no platform: its draft is refused, listed with the declaration to add', async () => {
  const tiers = fixtureTiers();
  delete tiers['01-primitives.tokens.json'].primitives.$extensions;
  const records = fixtureRecords([['background', 'var(--sys-color-chrome)', 'dialog']]);
  const { run } = await runIn(tiers, records);
  assert.ok(!run.signoff.gaps[0].bindings.some(b => b.role === 'primitives.shared.surface.layer.chrome'));
  assert.deepEqual(run.signoff.refused.map(r => r.reason), ['duplicate of primitives.shared.surface.layer.chrome; primitives.shared.surface.layer.chrome has no platform: ' +
    'declare "platform" (mobile, desktop or shared) in its $extensions["app.caelos"] or on an entry above it, then reuse it']);
});

test('the recount refuses a role link with no declared platform and lists the declaration to add', async () => {
  const label = [{ name: '--app-type-label', value: 'var(--base-type-size-px-16)' }];
  const records = fixtureRecords([['font-size', 'var(--app-type-label)', 'status-note', label]]);
  const { root } = await runIn(fixtureTiers(), records);
  assert.equal(recount({ checkout: root, records }).owned, 1);
  const file = join(root, 'token_catalog/01-primitives.tokens.json');
  const tiers = JSON.parse(readFileSync(file, 'utf8'));
  delete tiers.primitives.$extensions;
  delete tiers.primitives.shared.typography.size['mobile-label'].$extensions['app.caelos'].platform;
  writeFileSync(file, JSON.stringify(tiers));
  const count = recount({ checkout: root, records });
  assert.equal(count.owned, 0);
  assert.deepEqual(count.gaps[0].unknown_platform, ['primitives.shared.typography.size.mobile-label']);
  assert.equal(count.unknown_platform_links, 1);
  assert.deepEqual(count.unknown_platform, [{ path: 'primitives.shared.typography.size.mobile-label',
    declare: 'primitives.shared.typography.size.mobile-label has no platform: declare "platform" (mobile, desktop or shared) in its $extensions["app.caelos"] or on an entry above it' }]);
});

test('a second mobile value for one job stays in its type scale under a numbered name', async () => {
  const records = fixtureRecords([['font-size', 'var(--base-type-size-px-16)', 'title'], ['font-size', 'var(--base-type-size-px-20)', 'title']]);
  const { run } = await runIn(fixtureTiers(), records);
  assert.deepEqual(run.signoff.gaps.map(g => g.bindings[0].role),
    ['primitives.shared.typography.size.mobile-title', 'primitives.shared.typography.size.mobile-title-2']);
});
