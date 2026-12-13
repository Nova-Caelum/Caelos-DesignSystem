import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { hash } from '../atelier-engine/lib/openeasel-hash.mjs';
import { palette, planRepair } from '../atelier-engine/lib/openeasel-project.mjs';

const project = 'sketch';
const platform = 'mobile';
const colorLeaf = ($value, meta) => ({ $type: 'color', $value, $extensions: {
  'app.caelos': { platform, status: 'canon', lifecycle: 'promoted', ...meta }
} });
const color = { ink: colorLeaf('#123456', { tier: 0 }), light: colorLeaf('#789abc', { tier: 0 }) };
const use = { part: 'label', purpose: 'selected label', state: 'selected', variant: 'compact', property: 'color' };
const idle = colorLeaf('{sys.color.light}', { tier: 1, ...use, purpose: 'idle label', state: 'idle' });
const tiers = {
  '00-semantic.dark.tokens.json': { sys: { color } },
  '01-primitives.tokens.json': { primitives: { mobile: { tab: { idle } } } }
};
const recipe = { name: '@example/design', entry: 'mobile', component: 'Tab', platform, selector: '.tab',
  version: '1.0.0', input: 'primitives.mobile.tab.selected', purpose: use.purpose };
const draft = { version: 1, places: [{ occurrence: 'a', raw: '#123456', ...use }], gaps: [] };
const request = { base: hash(tiers), draft, job: 'job', evidence: hash(draft),
  addition: { occurrence: 'a', value: '#123456', path: recipe.input,
    reference: '{sys.color.ink}', rationale: 'Restore documented selection.' } };
const plan = (changes = {}) => planRepair({ project, platform, recipe, tiers, dependency: hash('pin'), ...request, ...changes });
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
function review(engine, decision) {
  const scope = hash(engine.reviewScope(decision));
  return { scope, signature: sign(null, Buffer.from(scope), privateKey).toString('base64') };
}

// Fake installer for journal unit tests only. Installed evidence is collected separately.
async function fixture() {
  const base = process.env.ATELIER_TEST_ROOT ?? join(homedir(), '.cache', 'atelier-tests');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'project-'));
  const open = options => palette({ root, project, dependency: () => hash('pin'), publicKey,
    authorize: (op, grant) => op === plan().operation && grant === 'authorized',
    install: ({ revision, library }) => ({ revision, library, installed: hash('test'), visual: hash('test'),
      behavior: hash('test'), accessibility: hash('test'), compatibility: hash('test') }), ...options });
  const engine = open();
  const prior = await engine.initialize(tiers, recipe);
  return { root, engine, open, prior, save: () => engine.save(request, 'authorized') };
}

test('recover a lost receipt and a failed install, then reuse without a second write', async () => {
  const { engine, prior, open, save } = await fixture();
  const pair = save();
  const { operation } = pair.record;
  const fresh = open({ authorize: () => assert.fail() });
  assert.deepEqual(fresh.save(request), pair);
  assert.throws(() => fresh.reviewScope('promote'));
  await assert.rejects(open({ install: () => ({}) }).resume(operation), /verification failed/);
  assert.deepEqual(engine.discover().verified, prior.verified);
  const result = await fresh.resume(operation);
  assert.deepEqual(await engine.resume(operation), result);
  const view = open().discover();
  assert.deepEqual(view.released, prior.released);
  assert.equal(view.pending, null);
  assert.deepEqual(view.lintReport.findings.map(f => f.rule), ['draft']);
  assert.match(readFileSync(join(view.folder, 'tokens.css'), 'utf8'), /var\(--sys-color-ink\)/);
  assert.throws(() => engine.save({ ...request, job: 'duplicate' }, 'authorized'));
});

test('grant, base, purpose, content and pins are not interchangeable', async () => {
  const { engine, open, save, root } = await fixture();
  assert.throws(() => engine.save(request, false));
  assert.throws(() => engine.save({ ...request, base: hash('old') }, 'authorized'));
  assert.throws(() => engine.save({ ...request, job: 'different' }, 'authorized'));
  assert.throws(() => plan({ recipe: { ...recipe, purpose: 'warning label' } }));
  assert.throws(() => open({ project: 'other' }).discover());
  assert.throws(() => open({ dependency: () => hash('moved') }).discover());
  const pair = save();
  const folder = join(root, pair.dir);
  const css = join(folder, 'library', 'tokens.css');
  const original = readFileSync(css);
  writeFileSync(css, '');
  await assert.rejects(engine.resume(pair.record.operation), /library changed/);
  writeFileSync(css, original);
  writeFileSync(join(folder, pair.names[0]), '{}');
  await assert.rejects(engine.resume(pair.record.operation), /catalog revision changed/);
});

test('different proposals retain both scopes and prevent activation', async () => {
  const { engine, open, save } = await fixture();
  const pair = save();
  const other = { ...request, job: 'other', addition: { ...request.addition, rationale: 'Competing edit.' } };
  const second = plan(other);
  const writer = open({ authorize: op => op === second.operation });
  assert.throws(() => writer.save(other), /conflicting draft/);
  assert.deepEqual(engine.discover().conflicts, [{ operation: second.operation, scope: second.scope }]);
  await assert.rejects(engine.resume(pair.record.operation), /uncontested/);
  assert.deepEqual(engine.discover().pending, pair);
});

test('a writer racing verification cannot silently replace a newer decision', async () => {
  const { engine, prior, open, save } = await fixture();
  const pair = save();
  const competing = open({ install: async () => {
    const result = await engine.verify(pair);
    await engine.decide('reject', review(engine, 'reject'));
    return result;
  } });
  await assert.rejects(competing.resume(pair.record.operation), /concurrent revision/);
  assert.deepEqual(engine.discover().verified, prior.verified);
});

for (const decision of ['reject', 'promote']) test('fresh exact review required to ' + decision, async () => {
  const { engine, prior, open, save } = await fixture();
  await engine.resume(save().record.operation);
  const stale = review(engine, decision);
  engine.track('another-preview');
  await assert.rejects(engine.decide(decision, stale), /signoff/);
  const receipt = review(engine, decision);
  await assert.rejects(engine.decide(decision === 'promote' ? 'reject' : 'promote', receipt), /signoff/);
  if (decision === 'promote') {
    await assert.rejects(open({ install: () => null }).decide(decision, receipt), /verification failed/);
    assert.deepEqual(open().discover().released, prior.released);
  }
  await engine.decide(decision, receipt);
  const view = open().discover();
  assert.deepEqual(view.verified, view.released);
  if (decision === 'reject') {
    assert.deepEqual(view.verified, prior.verified);
    assert.equal(view.review[0].id, 'another-preview');
    assert.throws(save, /withdrawn/);
  } else {
    assert.equal(view.verified.promoted, true);
    assert.deepEqual(view.lintReport.findings, []);
  }
});
