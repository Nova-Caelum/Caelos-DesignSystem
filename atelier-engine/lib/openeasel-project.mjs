import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual as equal } from 'node:util';
import { hash, lint, trace } from './openeasel-lint.mjs';
import { integrate } from './openeasel-integrate.mjs';
import { verifyReviewScope } from './openeasel-signoff.mjs';
import { match } from './openeasel-match.mjs';
import { discoverSharedRecipe, unknownSharedPlatforms } from './openeasel-shared.mjs';
import { sharedLibrary } from './openeasel-generate.mjs';
import { landSharedRecipe, landToken, writeSnapshot } from '../steps/generate.mjs';

const Ajv = createRequire(import.meta.url)('ajv/dist/2020');
const ajv = new Ajv({ strict: false }).addFormat('date-time', s => Number.isFinite(Date.parse(s)));
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../token_catalog/recipe.schema.json', import.meta.url))));
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const check = (ok, message) => { if (!ok) throw Error(message); };
const write = (path, data) => writeFileSync(path, data, { flag: 'wx', flush: true });
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const ext = leaf => leaf.$extensions['app.caelos'];
const find = (obj, name) => name.split('.').reduce((o, k) => Object.hasOwn(o, k) ? o[k] : undefined, obj);
const catalogOf = tiers => {
  const catalog = {};
  for (const tier of Object.values(tiers)) for (const [group, node] of Object.entries(tier)) {
    if (group.startsWith('$')) continue;
    check(/^[a-zA-Z][\w-]*$/.test(group) && !(group in catalog), 'ambiguous catalog group');
    catalog[group] = node;
  }
  return catalog;
};

// Read only. One typed color input on an existing complete shared component.
// A saved draft never becomes an approved token just to get through lint.
function audit(tiers, record, promoted = false) {
  const { draft, platform, recipe, addition, operation, project } = record;
  const { scope } = record;
  check(hash(scope) === operation && hash(draft) === scope.observation && hash(addition) === scope.request &&
    scope.project === project && scope.platform === platform && equal(recipe, scope.recipe) &&
    scope.change.path === addition.path && scope.change.token.$value === addition.reference,
    'changed operation');
  const catalog = catalogOf(tiers);
  const { path, occurrence, reference, value } = addition;
  const leaf = find(catalog, path);
  const info = ext(leaf);
  check(schema(info) && info.operation === operation && info.project === project &&
    info.owner === recipe.component && info.gapFill === 'reference' && info.lifecycle === (promoted ? 'promoted' : 'draft') &&
    info.platform === platform && info.tier === 1 && info.status === (promoted ? 'canon' : 'draft') &&
    info.evidence === scope.evidence && info.draftedBy === scope.job && info.base === scope.base && leaf.$value === reference,
    'invalid draft ownership');
  const role = '{' + path + '}';
  const binding = trace(catalog, role);
  check(binding.value === value && binding.chain.length === 2 && binding.chain[1].reference === reference, 'changed dependency');
  const rows = match({ draft, catalog, platform }).rows;
  check(rows.length === record.owners.length && rows.every((row, i) =>
    row.status === 'review' && row.proposals[0].path === record.owners[i]), 'rematch failed');
  const place = draft.places.find(p => p.occurrence === occurrence);
  const { part, state, property, variant } = place;
  const report = lint({ type: 'ir', platform, catalog: { ...catalog, purposes: { input: role } },
    artifact: { recipe: { parent: recipe.component, platform }, styles: [{ node: part, role }] },
    policy: { requiredParent: recipe.component },
    bindings: [{ part, state, property, variant, purpose: '/purposes/input', pointer: '/styles/0/role' }] });
  check(report.coverage.matched === 1 && (promoted ? !report.findings.length :
    report.findings.length === 1 && report.findings[0].rule === 'draft' && report.findings[0].subject === role), 'unexpected lint finding');
  return report;
}

export function planRepair({ project, platform, tiers, recipe, dependency, draft, addition, job, evidence }) {
  const catalog = catalogOf(tiers);
  const data = { catalog, platform, draft };
  const proposal = integrate({ ...data, match: match(data), additions: [addition] });
  check(proposal.status === 'review' && proposal.additions.length === 1, 'unresolved or duplicate repair');
  const [token] = proposal.additions;
  check(token.token.$type === 'color' && recipe.platform === platform &&
    recipe.input === token.path && recipe.purpose === ext(token.token).purpose &&
    digest(dependency) && digest(evidence) && [project, job].every(s => typeof s === 'string' && s.trim()),
    'invalid recipe input or evidence');
  const base = hash(tiers);
  const scope = { purpose: 'project draft only', project, platform, base, dependency, recipe, job, evidence,
    change: token, observation: hash(draft), request: hash(addition) };
  return { scope, operation: hash(scope), owners: proposal.rows.map(row => row.owner) };
}

// The Engine supplies the root, current dependency pin, draft authority and
// independent installer. None are accepted from a guide or a repair request.
// Immutable revisions and an atomic, no-replace link provide compare-and-swap.
// Orphan staging directories have no authority and are never matched.
export function palette({ root, project, dependency, authorize, install, publicKey }) {
  check(realpathSync(root) === resolve(root), 'use a real project root');
  const staging = () => mkdtempSync(join(root, 'revision-'));
  const at = n => join(root, 'state-' + n + '.json');
  const pinned = state => {
    check(state.project === project && state.dependency === dependency() && digest(state.dependency),
      'wrong project or stale dependencies');
  };
  function current() {
    const ids = readdirSync(root).filter(f => /^state-\d+\.json$/.test(f));
    const state = read(at(ids.length - 1));
    pinned(state);
    check(state.n === ids.length - 1, 'broken journal');
    return state;
  }
  function append(state, change) {
    const next = { ...state, ...change, n: state.n + 1 };
    pinned(next);
    const file = join(staging(), 'manifest.json');
    write(file, JSON.stringify(next, null, 2));
    try { linkSync(file, at(next.n)); } catch (error) {
      if (error.code === 'EEXIST') throw Error('concurrent revision, compare both proposals');
      throw error;
    }
    return next;
  }
  function snapshot(tiers, recipe, pin, owner, promoted = false) {
    const dir = staging();
    const revision = hash(tiers);
    writeSnapshot(dir, tiers);
    const pair = { dir: basename(dir), revision, names: Object.keys(tiers).sort(), recipe, owner, ...(promoted && { promoted }), dependency: pin };
    const saved = readTiers(pair);
    const files = generate(pair, saved);
    mkdirSync(join(dir, 'library'));
    for (const [name, bytes] of Object.entries(files)) write(join(dir, 'library', name), bytes);
    return { ...pair, library: hash(files) };
  }
  function readTiers(pair) {
    check(/^revision-[\w-]+$/.test(pair.dir) && pair.names.every(s => /^(?:0[0-5]-[\w.-]+|06-regions)\.tokens\.json$/.test(s)),
      'invalid snapshot paths');
    const tiers = Object.fromEntries(pair.names.map(name => [name, read(join(root, pair.dir, name))]));
    check(hash(tiers) === pair.revision, 'catalog revision changed');
    return tiers;
  }
  function generate(pair, tiers) {
    return sharedLibrary({ ...pair, platform: pair.recipe.platform, catalog: catalogOf(tiers) });
  }
  function inspect(pair) {
    pinned({ project, dependency: pair.dependency });
    const tiers = readTiers(pair);
    const files = generate(pair, tiers);
    const folder = join(root, pair.dir, 'library');
    check(hash(files) === pair.library && equal(Object.keys(files).sort(), readdirSync(folder).sort()) &&
      Object.entries(files).every(([k, v]) => readFileSync(join(folder, k), 'utf8') === v), 'library changed');
    const record = pair.promoted ? pair.promotion : pair.record;
    if (pair.owner) check(record?.project === project && record.scope.dependency === pair.dependency &&
      equal(record.recipe, pair.recipe) && record.addition.path === pair.owner, 'changed recipe');
    const lintReport = record ? audit(tiers, record, pair.promoted) : null;
    return { tiers, folder, lintReport };
  }
  async function verify(pair) {
    const { folder } = inspect(pair);
    const result = await install({ folder, revision: pair.revision, library: pair.library, dependency: pair.dependency });
    check(result?.revision === pair.revision && result.library === pair.library &&
      ['installed', 'visual', 'behavior', 'accessibility', 'compatibility'].every(k => digest(result[k])),
      'installed verification failed');
    inspect(pair);
    return result;
  }
  function releaseBlockers(tiers, recipe) {
    if (!recipe.path) return {};
    return { releaseBlockers: {
      pending: recipe.pending, unknownPlatforms: unknownSharedPlatforms(catalogOf(tiers),recipe)
    } };
  }
  async function initialize(tiers, recipe) {
    check(!readdirSync(root).length, 'project already initialized');
    tiers = structuredClone(tiers);
    recipe = structuredClone(recipe);
    const pin = dependency();
    const blockers = releaseBlockers(tiers,recipe);
    const complete = recipe.path && !blockers.releaseBlockers.pending.length &&
      !blockers.releaseBlockers.unknownPlatforms.length;
    const pair = snapshot(tiers, recipe, pin, null, Boolean(complete));
    pair.checks = await verify(pair);
    return append({ project, dependency: pin, n: -1 }, {
      ...blockers,
      released: recipe.name === '@nova-caelum/ui' && !complete ? null : pair, verified: pair, pending: null, withdrawn: [], conflicts: [], review: []
    });
  }
  function save(input, grant) {
    const request = structuredClone(input);
    const state = current();
    const { verified, pending, withdrawn } = state;
    const { draft, addition, job, evidence, base } = request;
    const fingerprint = hash(request);
    for (const pair of [pending, verified]) {
      if (pair?.record?.fingerprint === fingerprint) { inspect(pair); return pair; }
    }
    check(!withdrawn.includes(fingerprint), 'withdrawn draft');
    const { tiers } = inspect(verified);
    const { recipe, dependency: pin } = verified;
    const plan = planRepair({ tiers, project, recipe, dependency: pin, platform: recipe.platform, draft, addition, job, evidence });
    const { operation, scope, owners } = plan;
    check(base === verified.revision && authorize(operation, grant) === true, 'stale base or invalid grant');
    if (pending) {
      if (!state.conflicts.some(c => c.operation === operation))
        append(state, { conflicts: [...state.conflicts, { operation, scope }] });
      throw Error('conflicting draft');
    }
    const record = { project, draft, recipe, platform: recipe.platform, addition, operation, owners, fingerprint, scope };
    const updated = landToken(tiers, scope.change, {
      project, operation, draftedBy: job, draftedAt: new Date().toISOString(), owner: recipe.component,
      evidence, base, provisional: ['$value'], rationale: addition.rationale
    });
    audit(updated, record);
    const pair = { ...snapshot(updated, recipe, pin, addition.path), record, previous: verified.dir };
    inspect(pair);
    append(state, { pending: pair });
    return pair;
  }
  async function resume(operation) {
    const state = current();
    if (state.verified.record?.operation === operation && operation) {
      inspect(state.verified);
      return state.verified;
    }
    const pair = state.pending;
    check(pair && pair.record.operation === operation && !state.conflicts.length, 'no uncontested operation');
    check(pair.previous === state.verified.dir, 'stale base');
    inspect(state.verified);
    const checks = await verify(pair);
    inspect(state.verified);
    return append(state, { verified: { ...pair, checks }, pending: null }).verified;
  }
  function discover() {
    const state = current();
    const { verified, pending, conflicts, review } = state;
    const { tiers, folder, lintReport } = inspect(verified);
    if (state.released && verified.recipe.name === '@nova-caelum/ui') {
      check(state.released.promoted === true && equal(state.released,verified), 'invalid shared release');
    }
    return { verified, folder, lintReport, pending, conflicts, review, released: state.released,
      ...releaseBlockers(tiers,verified.recipe) };
  }
  // Engine-side review, deliberately unavailable to the guide. A final
  // signature binds the actual verified pair, affected previews and decisions.
  function track(id) {
    const state = current();
    const pair = state.verified;
    check(pair.record && typeof id === 'string' && id.trim(), 'no verified draft dependency');
    if (!state.dependents?.includes(id)) append(state, { dependents: [...(state.dependents ?? []), id] });
  }
  function scopeFor(state, decision) {
    const pair = state.pending ?? state.verified;
    check(pair.record && ['reject', 'promote'].includes(decision), 'no draft decision');
    inspect(pair);
    check(decision === 'reject' || (!state.pending && !state.conflicts.length && pair.checks &&
      !state.review.length), 'unverified or disputed draft');
    return { version: 1, purpose: 'OpenEasel final job review', decision, project, n: state.n,
      operation: pair.record.operation, candidate: hash(pair), verification: hash(pair.checks),
      fields: { [pair.owner]: pair.record.addition.reference }, dependency: pair.dependency,
      affected: state.dependents ?? [], conflicts: hash(state.conflicts) };
  }
  async function decide(decision, receipt) {
    const state = current();
    const scope = scopeFor(state, decision);
    verifyReviewScope(scope, receipt, publicKey);
    const pair = state.pending ?? state.verified;
    const reviewRecord = { scope, receipt };
    if (decision === 'reject') {
      inspect(state.released);
      return append(state, { verified: state.released, pending: null, conflicts: [], dependents: [],
        withdrawn: [...state.withdrawn, pair.record.fingerprint], reviewRecord,
        review: [...state.review, ...scope.affected.map(id => ({ id, operation: scope.operation }))] });
    }
    const { tiers } = inspect(pair);
    const info = ext(find(catalogOf(tiers), pair.owner));
    check(equal(info.provisional, ['$value']) && schema(info) && info.gapFill === 'reference',
      'unresolved provisional fields');
    Object.assign(info, { lifecycle: 'promoted', status: 'canon', provisional: [] });
    const { draft, platform } = pair.record;
    const data = { draft, catalog: catalogOf(tiers), platform };
    const checked = integrate({ ...data, match: match(data) });
    check(checked.status === 'review' && equal(checked.rows.map(r => r.owner), pair.record.owners),
      'promotion rematch failed');
    const promoted = snapshot(tiers, pair.recipe, pair.dependency, pair.owner, true);
    promoted.promotion = pair.record;
    promoted.checks = await verify(promoted);
    inspect(pair);
    return append(state, { released: promoted, verified: promoted, reviewRecord, dependents: [] });
  }
  const initializeShared = (tiers, request) => initialize(tiers, discoverSharedRecipe(catalogOf(tiers), request));
  function integrateShared(tiers, draft, jobId) {
    const contract = ajv.compile(read(new URL('../contracts/integrate.schema.json', import.meta.url)));
    check(contract({jobId, drafts:[draft], gaps:[]}) && draft.case !== 'paint-support' &&
      draft.recipe.status === 'draft' && draft.recipe.gapFill === 'reference', 'invalid shared draft');
    const request = {component: draft.recipe.implementation?.component, platform: draft.recipe.platform, mode:'dark'};
    const updated = landSharedRecipe(tiers, draft, jobId);
    const recipe = discoverSharedRecipe(catalogOf(updated), request);
    check(recipe.path === draft.entry, 'misrouted shared recipe');
    return initialize(updated, recipe);
  }
  return { initialize, initializeShared, integrateShared, save, resume, discover, verify, track, decide,
    reviewScope: decision => scopeFor(current(), decision) };
}
