import { createHash } from 'node:crypto';
import {
  existsSync, readFileSync, readdirSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { errorsByFile, runGateAtCommit, validateGateReport } from './gate-at-commit.mjs';
import { endsInK15 } from './gap-fills.mjs';
import {
  GAP_REPAIR_SIGNOFF, catalogEntries, rowBindings, screenDrafts,
} from './screen-drafts.mjs';
import { isStateRecord, jobStateSignoffProblems } from './state-signoff.mjs';

const refusedModelFamilies = JSON.parse(
  readFileSync(new URL('../refused-models.json', import.meta.url), 'utf8'),
).models.map((model) => model.toLowerCase());
const pinFiles = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock']);
const outputHashesName = 'output-hashes.json';
// Apply rebuilds an existing screen, so its proof is fail, then pass (Daniel,
// 2026-12-15): each declared target fails the enforcer gate on the app base
// commit, and after the run every target and touched file reads 0 and the app
// total is lower. Assemble and other chains make new screens that cannot fail
// first; they keep the gate-results check.
const failThenPassChains = new Set(['apply', 'apply-try']);
const toleranceFile = 'gate-baseline.json';
// Engine-written files in the job folder that the snapshot also covers. Craft
// writes wireframe.json, and the state list Daniel approves is built from it.
const jobOutputs = ['wireframe.json'];

// Engine-written files in the design-system package that the snapshot also covers:
// with the switch on, the land step installs each openeasel/<Name>.json source and
// its build output, and lists them in template-land.json.
function installedOutputs(jobFolder) {
  const file = jobFolder && path.join(jobFolder, 'template-land.json');
  if (!file || !existsSync(file)) return [];
  const land = readJson(file, 'template-land.json');
  if (land?.generator !== 'openeasel') return [];
  return land.components.flatMap(({ source, installed }) => [source, ...installed]);
}

function readJson(file, label = file) {
  let source;
  try {
    source = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`${label} cannot be read: ${error.message}`);
  }
  try {
    return JSON.parse(source);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
}

function removeLifecycle(value, parentKey = null) {
  if (Array.isArray(value)) return value.map((child) => removeLifecycle(child, parentKey));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !(parentKey === 'app.caelos' && key === 'lifecycle'))
    .map(([key, child]) => [key, removeLifecycle(child, key)]));
}

function tierFile(output) {
  return output.tierFile === true || /^\d\d-[\w.-]+\.tokens\.json$/.test(path.basename(output.path));
}

function hashBytes(bytes, output) {
  let source = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (tierFile(output)) {
    source = Buffer.from(JSON.stringify(removeLifecycle(JSON.parse(source.toString('utf8')))));
  }
  return createHash('sha256').update(source).digest('hex');
}

function repositories(finish) {
  return [
    ['designSystem', finish.designSystem],
    ...(finish.app ? [['app', finish.app]] : []),
  ];
}

function includedOutput(repository, output) {
  return !(repository === 'app' && pinFiles.has(output.path));
}

export function captureEngineOutputHashes(finish, jobFolder = null) {
  const snapshot = {};
  for (const [repository, config] of repositories(finish)) {
    if (!config?.folder || !Array.isArray(config.outputs)) {
      throw new Error(`finish.${repository} must name a folder and declared outputs`);
    }
    snapshot[repository] = {};
    const installed = repository === 'designSystem' ? installedOutputs(jobFolder).map((file) => ({ path: file })) : [];
    for (const output of [...config.outputs.filter((entry) => includedOutput(repository, entry)), ...installed]) {
      const file = path.join(config.folder, output.path);
      snapshot[repository][output.path] = { hash: hashBytes(readFileSync(file), output), tierFile: tierFile(output) };
    }
  }
  const job = jobFolder ? jobOutputs.filter((name) => existsSync(path.join(jobFolder, name))) : [];
  if (job.length) {
    snapshot.job = Object.fromEntries(job.map((name) => [name, {
      hash: hashBytes(readFileSync(path.join(jobFolder, name)), { path: name }), tierFile: false,
    }]));
  }
  return snapshot;
}

export function storeEngineOutputHashes(jobFolder, finish) {
  const file = path.join(jobFolder, outputHashesName);
  if (existsSync(file)) return readJson(file, outputHashesName);
  const snapshot = captureEngineOutputHashes(finish, jobFolder);
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return snapshot;
}

export function readEngineOutputHashes(jobFolder) {
  return readJson(path.join(jobFolder, outputHashesName), outputHashesName);
}

async function outputWasEdited({
  finish, snapshot, state, git, jobFolder,
}) {
  for (const [file, recorded] of Object.entries(snapshot.job || {})) {
    const current = path.join(jobFolder, file);
    if (!existsSync(current) || hashBytes(readFileSync(current), { path: file }) !== recorded.hash) return true;
  }
  for (const [repository, config] of repositories(finish)) {
    const commit = repository === 'designSystem' ? state.designSystemMergeCommit : state.appMergeCommit;
    if (!commit) continue;
    for (const [file, recorded] of Object.entries(snapshot[repository] || {})) {
      try {
        const bytes = await git.readFileAt({ folder: config.folder, commit, file });
        if (hashBytes(bytes, { path: file, tierFile: recorded.tierFile }) !== recorded.hash) return true;
      } catch {
        return true;
      }
    }
  }
  return false;
}

function eventRecords(jobFolder) {
  const file = path.join(jobFolder, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

function modelEvidence(jobFolder) {
  const chain = readJson(path.join(jobFolder, 'chain.json'), 'chain.json');
  const modelSteps = chain.steps.filter(({ kind }) => kind === 'model').map(({ step }) => step);
  const recorded = eventRecords(jobFolder)
    .filter(({ kind, model_source: source, model }) => kind === 'node.enter'
      && source === 'run-setting' && typeof model === 'string' && model.trim())
    .map(({ step, node, model }) => ({ node: step || node, model }));
  return {
    models: recorded.map(({ model }) => model),
    missing: modelSteps.filter((step) => !recorded.some(({ node }) => node === step)),
  };
}

export function isRefusedModel(model) {
  return model.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    .some((token) => refusedModelFamilies.some((family) => token === family
      || (token.startsWith(family) && /^\d/.test(token.slice(family.length)))));
}

function hasRefusedModel(models) {
  return models.some(isRefusedModel);
}

async function readCatalog({ job, commit, git }) {
  if (!commit) return [];
  const folder = job.finish.designSystem.folder;
  const files = await git.listFilesAt({ folder, commit, directory: 'token_catalog' });
  const entries = [];
  for (const file of files.filter((name) => /^token_catalog\/\d\d-[\w.-]+\.json$/.test(name))) {
    entries.push(...catalogEntries(file, JSON.parse((await git.readFileAt({ folder, commit, file })).toString('utf8'))));
  }
  return entries;
}

function backendFile(file) {
  return file === 'lib/mock-aelpha-client.ts' || file.startsWith('lib/aelpha-client/');
}

function successfulIds(checks) {
  return (checks || []).map((check) => typeof check === 'number' ? check : check.id);
}

function readTierZeroOwner(jobFolder, job, gate = null, signoffs = []) {
  const expand = job.chain === 'expand';
  const relative = expand ? job.finish.tierZeroReport : job.finish.gateResults;
  const owner = expand ? 'lock build' : 'enforcer gate';
  if (typeof relative !== 'string' || !relative) {
    throw new Error(`job ${job.id} has no ${expand ? 'finish.tierZeroReport' : 'finish.gateResults'} owner file`);
  }
  const document = !expand && gate
    ? gate
    : readJson(path.join(jobFolder, relative), `job ${job.id} tier-zero owner ${relative}`);
  if (!Array.isArray(document.namesNotReachingTier0)) {
    throw new Error(`job ${job.id} tier-zero owner ${relative} has no namesNotReachingTier0 array`);
  }
  const signedOff = signedOffEntryMap(signoffs);
  const entries = expand
    ? document.namesNotReachingTier0.filter((entry) => signedOff.has(entryKey(entry.file, entry.name)))
    : document.namesNotReachingTier0;
  return { owner, file: relative, entries };
}

const short = (commit) => String(commit).slice(0, 7);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function declaredTargets(job) {
  const targets = job.targets;
  if (!Array.isArray(targets) || targets.length === 0) {
    return { targets: [], problems: [`job ${job.id} declares no target files (job.targets): pass each one to ae try with --target <app-relative path>; the proof needs each target failing the gate before the run`] };
  }
  const problems = targets
    .filter((target, index) => typeof target !== 'string' || !target || path.isAbsolute(target)
      || target.split(/[\\/]/).includes('..') || targets.indexOf(target) !== index)
    .map((target) => `job.targets entry ${JSON.stringify(target)} is not a unique app-relative file path`);
  return { targets: problems.length ? [] : targets, problems };
}

// A tolerance file the proof cannot read is a refusal, not a zero.
async function toleratedTotal({ git, folder, commit, refusals }) {
  try {
    return await readToleratedTotal({ git, folder, commit });
  } catch (error) {
    refusals.push(error.message);
    return null;
  }
}

async function readToleratedTotal({ git, folder, commit }) {
  let bytes;
  try {
    bytes = await git.readFileAt({ folder, commit, file: toleranceFile });
  } catch {
    return 0;
  }
  let counts;
  try {
    counts = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error(`${toleranceFile} at app commit ${short(commit)} is not valid JSON`);
  }
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
    throw new Error(`${toleranceFile} at app commit ${short(commit)} must hold counts by file and rule`);
  }
  let total = 0;
  for (const [file, rules] of Object.entries(counts)) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
      throw new Error(`${toleranceFile} at app commit ${short(commit)} has no rule counts for ${file}`);
    }
    for (const [rule, count] of Object.entries(rules)) {
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new Error(`${toleranceFile} at app commit ${short(commit)} has an invalid count for ${file} (${rule})`);
      }
      total += count;
    }
  }
  return total;
}

// CLS-163. The engine runs the gate itself on the app base commit and on the app
// merge commit; it never uses gate-baseline.json or the executor's numbers for
// the counts. The tolerance file is read only to refuse a rise in its total.
async function applyProof({ job, state, git, gateRunner, changed }) {
  const app = job.finish.app;
  const { targets, problems } = declaredTargets(job);
  const refusals = [...problems];
  const before = validateGateReport(
    await gateRunner({ folder: app.folder, commit: app.baseCommit, configCommit: app.baseCommit }),
    `enforcer gate on app base ${short(app.baseCommit)}`,
  );
  const beforeCounts = errorsByFile(before);
  const targetsBefore = Object.fromEntries(targets.map((target) => [target, beforeCounts.get(target) ?? 0]));
  const passingBefore = targets.filter((target) => targetsBefore[target] === 0);
  for (const target of passingBefore) {
    refusals.push(`${target} has 0 findings before the run on app base ${short(app.baseCommit)}: a target must fail the gate first, so the run is invalid`);
  }
  const proof = {
    targets_before: targetsBefore, targets_after: null, app_total_before: before.errors, app_total_after: null,
    app_tolerated_before: await toleratedTotal({ git, folder: app.folder, commit: app.baseCommit, refusals }),
    app_tolerated_after: null, run_valid: targets.length > 0 && passingBefore.length === 0,
  };
  if (!state.appMergeCommit) return { proof, refusals };
  const after = validateGateReport(
    await gateRunner({ folder: app.folder, commit: state.appMergeCommit, configCommit: app.baseCommit }),
    `enforcer gate on app merge ${short(state.appMergeCommit)}`,
  );
  const afterCounts = errorsByFile(after);
  // A target gone from the merge (deleted, or renamed away) reads no findings
  // only because it is gone: it reads null and refuses the job.
  const deleted = [];
  for (const target of targets) {
    const present = await git.listFilesAt({ folder: app.folder, commit: state.appMergeCommit, directory: target });
    if (present.includes(target)) continue;
    deleted.push(target);
    refusals.push(`target ${target} was deleted; fail-then-pass needs the file to exist and read 0 (absent at app merge ${short(state.appMergeCommit)})`);
  }
  proof.targets_after = Object.fromEntries([...new Set([...targets, ...changed])]
    .map((file) => [file, deleted.includes(file) ? null : afterCounts.get(file) ?? 0]));
  for (const [file, count] of Object.entries(proof.targets_after)) {
    if (count > 0) {
      refusals.push(`${file} has ${plural(count, 'finding')} after the run at app merge ${short(state.appMergeCommit)}: every target and touched file must read 0`);
    }
  }
  proof.app_total_after = after.errors;
  if (!(after.errors < before.errors)) {
    refusals.push(`app total ${after.errors} after the run is not lower than ${before.errors} before (gate errors at app merge ${short(state.appMergeCommit)} and app base ${short(app.baseCommit)})`);
  }
  proof.app_tolerated_after = await toleratedTotal({ git, folder: app.folder, commit: state.appMergeCommit, refusals });
  if (proof.app_tolerated_after !== null && proof.app_tolerated_before !== null
    && proof.app_tolerated_after > proof.app_tolerated_before) {
    refusals.push(`${toleranceFile} tolerated total rose from ${proof.app_tolerated_before} to ${proof.app_tolerated_after}: tolerances may only shrink`);
  }
  return { proof, refusals };
}

// The gap-repair sign-off at a design-system commit, and whether the job's own
// design change wrote it. With no file there, a job is not tied to it (unless the
// job removed it); a file that is there but has no gaps and drafts lists refuses
// every job, because no job's rows can be read from it.
async function readGapRepair({ job, commit, label, git }) {
  const design = job.finish.designSystem;
  const wrote = Boolean(design.baseCommit) && (await git.changedFiles({
    folder: design.folder, baseCommit: design.baseCommit, commit,
  })).includes(GAP_REPAIR_SIGNOFF);
  const refusal = `${GAP_REPAIR_SIGNOFF} at ${label} has no gaps and drafts lists`;
  const present = (await git.listFilesAt({ folder: design.folder, commit, directory: 'token_catalog' }))
    .includes(GAP_REPAIR_SIGNOFF);
  if (!present) return { signoff: null, wrote, refusal: wrote ? refusal : null };
  let signoff = null;
  try {
    signoff = JSON.parse((await git.readFileAt({ folder: design.folder, commit, file: GAP_REPAIR_SIGNOFF })).toString('utf8'));
  } catch {
    signoff = null;
  }
  if (signoff && Array.isArray(signoff.gaps) && Array.isArray(signoff.drafts)) return { signoff, wrote, refusal: null };
  return { signoff: null, wrote, refusal };
}

// CLS-168. The sign-off route at a design-system commit, from the one predicate
// (screen-drafts.mjs) over its three inputs there: the catalog, the catalog at
// the job's design base, and the gap-repair sign-off. A job whose screen depends
// on a draft takes the promote route, and every other job the states route. The
// evidence reads the route at the design merge; finish reads it at the commit it
// is about to put up for review, before each pull request opens.
export async function signoffRouteAt({
  job, commit, git, label = `design merge ${short(commit)}`,
}) {
  const design = job.finish.designSystem;
  const catalog = await readCatalog({ job, commit, git });
  const baseCatalog = design.baseCommit ? await readCatalog({ job, commit: design.baseCommit, git }) : null;
  const gapRepair = await readGapRepair({
    job, commit, label, git,
  });
  const screen = screenDrafts({
    job, catalog, baseCatalog, gapRepair: gapRepair.signoff,
  });
  return {
    route: screen.drafting ? 'promote' : 'states', screen, catalog, gapRepair,
  };
}

// K15: every gap ends in a reference draft, the nearest entry or a placeholder.
// It applies to the job's own gap rows (screen-drafts.mjs), and to every row
// when the job wrote the sign-off: a row that ends in any other fill, or a draft
// the rows bind that is not in the merge catalog, is a deferral with no draft
// and fails the job. A job with no rows on the sign-off is not checked against it.
function k15Evidence({ rows, gapRepair, wrote, catalog, merge }) {
  const tokens = new Set(catalog.filter((entry) => entry.token).map((entry) => entry.id));
  const bound = new Set(rowBindings(rows));
  const name = (gap) => `${gap.part} ${gap.property} (${gap.occurrence})`;
  const outside = rows.filter((gap) => !endsInK15(gap.fill));
  const missing = gapRepair.drafts.filter((draft) => (wrote || bound.has(draft)) && !tokens.has(draft));
  return {
    outside,
    missing,
    refusals: [
      ...outside.map((gap) => `gap ${name(gap)} ends as ${gap.fill} with no draft: K15 needs a reference draft, the nearest entry or a placeholder`),
      ...missing.map((draft) => `gap-repair draft ${draft} is not in the catalog at design merge ${short(merge)}: the gap it fills has no draft`),
    ],
  };
}

async function collectJobEvidence({
  jobFolder, evidenceFolder, snapshot, state, git, deployRecord, gateRunner = runGateAtCommit,
}) {
  const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
  const finish = job.finish;
  const signoff = readJson(path.join(jobFolder, 'signoff.json'), 'signoff.json');
  const signoffs = signoffRecords(jobFolder);
  const appRequired = Boolean(finish.app);
  const failThenPass = appRequired && failThenPassChains.has(job.chain);
  const behaviour = appRequired
    ? readJson(path.join(jobFolder, finish.behaviourResults), 'behaviour results')
    : { summary: { failed: 0 } };
  const gate = appRequired
    ? readJson(path.join(jobFolder, finish.gateResults), `job ${job.id} gate results ${finish.gateResults}`)
    : { errors: 0 };
  const tierZero = readTierZeroOwner(jobFolder, job, gate, signoffs);
  const merge = state.designSystemMergeCommit;
  // With no design merge there is no catalog to read, so no route; the missing
  // merge is refused below.
  const routing = merge ? await signoffRouteAt({ job, commit: merge, git }) : null;
  const catalog = routing?.catalog ?? [];
  const gapRepair = routing?.gapRepair ?? { signoff: null, wrote: false, refusal: null };
  const screen = routing?.screen ?? { rows: [], drafts: [] };
  const { drafts } = screen;
  const signoffRoute = routing?.route ?? null;
  const model = modelEvidence(jobFolder);
  const engineOutputEdited = await outputWasEdited({
    finish, snapshot, state, git, jobFolder,
  });
  const changed = finish.app && state.appMergeCommit
    ? await git.changedFiles({
      folder: finish.app.folder, baseCommit: finish.app.baseCommit, commit: state.appMergeCommit,
    }) : [];
  const tierZeroEntries = tierZero.owner === 'enforcer gate'
    ? tierZero.entries.filter((entry) => changed.includes(entry.file))
    : tierZero.entries;
  const backendFiles = changed.filter(backendFile);
  const behavioursFailed = behaviour.summary.failed;
  if (!Number.isInteger(behavioursFailed)) throw new Error('behaviour results have no integer summary.failed');
  if (!Number.isInteger(gate.errors)) throw new Error('gate results have no integer errors count');
  const signedAt = Date.parse(signoff.signedAt);
  if (!Number.isFinite(signedAt)) throw new Error('sign-off record has no valid signedAt timestamp');
  const signoffAfterMerge = Boolean(state.appMergedAt) && signedAt > Date.parse(state.appMergedAt);
  const designChecksPassed = successfulIds(state.designSystemCheckRunIds).length > 0;
  const appChecksPassed = !appRequired || successfulIds(state.appCheckRunIds).length > 0;
  const deployMatchesAppMerge = !appRequired || Boolean(
    state.appMergeCommit && deployRecord?.id && await git.isAncestor({
      folder: finish.app.folder, ancestor: state.appMergeCommit, commit: deployRecord.id,
    }),
  );
  const apply = failThenPass ? await applyProof({ job, state, git, gateRunner, changed }) : null;
  const k15Rows = gapRepair.wrote ? gapRepair.signoff?.gaps ?? [] : screen.rows;
  const k15 = gapRepair.refusal
    ? { outside: [], missing: [], refusals: [gapRepair.refusal] }
    : gapRepair.signoff && (gapRepair.wrote || k15Rows.length > 0)
      ? k15Evidence({ rows: k15Rows, gapRepair: gapRepair.signoff, wrote: gapRepair.wrote, catalog, merge })
      : null;

  // Each refusal names what failed and the numbers (Build Gospel rule 5).
  const refusals = [];
  const refuse = (failed, message) => { if (failed) refusals.push(message); };
  if (signoffRoute === 'promote') {
    refuse(signoff.status !== 'promoted' || signoff.jobId !== job.id, `job ${job.id} takes the promote route (its screen depends on drafted catalog entries) and signoff.json is not a complete promote record for this job (status ${JSON.stringify(signoff.status)}, jobId ${JSON.stringify(signoff.jobId)})`);
    refuse(drafts.length > 0, `${plural(drafts.length, 'catalog entry', 'catalog entries')} the screen of ${job.id} depends on still read draft at design merge: ${drafts.map(({ id }) => id).join(', ')}`);
  } else if (signoffRoute === 'states') {
    if (!isStateRecord(signoff)) {
      refusals.push(`job ${job.id}'s screen depends on no catalog draft and has no state-by-state sign-off: signoff.json must list each state Daniel approved (route "states")`);
    } else {
      refusals.push(...jobStateSignoffProblems(jobFolder, signoff, job.id).map((problem) => `state sign-off: ${problem}`));
      refuse(!snapshot.job?.['wireframe.json'], 'the engine-output snapshot holds no wireframe.json hash, so the state list cannot be tied to the run\'s wireframe');
    }
  }
  refuse(signoffAfterMerge, `sign-off signed at ${signoff.signedAt}, after the app merge at ${state.appMergedAt}`);
  refuse(model.missing.length > 0, `model ${plural(model.missing.length, 'step')} with no run-setting record: ${model.missing.join(', ')}`);
  refuse(hasRefusedModel(model.models), `a refused model ran: ${model.models.filter(isRefusedModel).join(', ')}`);
  refuse(behavioursFailed !== 0, `${plural(behavioursFailed, 'behaviour')} failed`);
  refuse(backendFiles.length > 0, `${plural(backendFiles.length, 'backend file')} changed: ${backendFiles.join(', ')}`);
  if (apply) refusals.push(...apply.refusals);
  else refuse(gate.errors !== 0, `gate results ${finish.gateResults} report ${plural(gate.errors, 'gate error')}`);
  refuse(tierZeroEntries.length > 0, `${plural(tierZeroEntries.length, 'name')} in changed files do not reach tier 0`);
  refuse(engineOutputEdited, 'an engine output was edited after the run');
  if (k15) refusals.push(...k15.refusals);
  refuse(!state.designSystemMergeCommit, 'the design-system pull request has no merge commit');
  refuse(!designChecksPassed, 'the design-system merge has no successful check run');
  refuse(!appChecksPassed, 'the app merge has no successful check run');
  if (appRequired) {
    refuse(!state.appMergeCommit, 'the app pull request has no merge commit');
    refuse(!deployRecord, 'there is no deploy record');
    refuse(Boolean(deployRecord) && !deployMatchesAppMerge, `deploy ${deployRecord?.id} does not descend from the app merge ${state.appMergeCommit ? short(state.appMergeCommit) : '(none)'}`);
  }
  const report = {
    job_passed: refusals.length === 0,
    behaviours_failed: behavioursFailed,
    backend_files_changed: backendFiles.length,
    engine_output_edited_after_run: engineOutputEdited,
    design_system_merge_commit: state.designSystemMergeCommit || null,
    app_merge_commit: state.appMergeCommit || null,
    design_system_check_run_ids: successfulIds(state.designSystemCheckRunIds),
    app_check_run_ids: successfulIds(state.appCheckRunIds),
    deploy_record: deployRecord || null,
    deploy_matches_app_merge: deployMatchesAppMerge,
    draft_catalog_entries: drafts,
    model_steps_missing_records: model.missing,
    names_not_reaching_tier_0: tierZeroEntries.length,
    names_not_reaching_tier_0_entries: tierZeroEntries,
    signoff_route: signoffRoute,
    targets_before: apply?.proof.targets_before ?? null,
    targets_after: apply?.proof.targets_after ?? null,
    app_total_before: apply?.proof.app_total_before ?? null,
    app_total_after: apply?.proof.app_total_after ?? null,
    app_tolerated_before: apply?.proof.app_tolerated_before ?? null,
    app_tolerated_after: apply?.proof.app_tolerated_after ?? null,
    run_valid: apply ? apply.proof.run_valid : null,
    gap_repair_fills_outside_k15: k15 ? k15.outside.length : null,
    gap_repair_drafts_not_in_catalog: k15 ? k15.missing.length : null,
    refusals,
  };
  return { file: finish.evidenceFile, report };
}

export async function writeJobEvidence(options) {
  const { file, report } = await collectJobEvidence(options);
  writeFileSync(path.join(options.evidenceFolder, file), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

function signoffRecords(jobFolder) {
  return readdirSync(jobFolder)
    .filter((name) => /^signoff(?:[-.].*)?\.json$/.test(name) || name === 'signoff.json')
    .sort()
    .map((name) => readJson(path.join(jobFolder, name), name))
    .filter((record) => record.status === 'promoted' || (isStateRecord(record) && record.status === 'approved'));
}

function entryKey(file, id) {
  return `${file}\0${id}`;
}

function signedOffEntryMap(records) {
  return new Map(records.flatMap((record) => [...(record.promoted || []), ...(record.skipped || [])])
    .map((entry) => [entryKey(entry.file, entry.id), entry]));
}

function catalogGapEntries(job) {
  const entries = [];
  const visit = (value, keys, file) => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(child, [...keys, String(index)], file));
      return;
    }
    if (!value || typeof value !== 'object') return;
    const metadata = value.$extensions?.['app.caelos'];
    if (metadata?.draftedBy === job.id && typeof metadata.gapFill === 'string') {
      entries.push({ file, id: keys.join('.'), catalog_gap_fill: metadata.gapFill });
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== '$extensions') visit(child, [...keys, key], file);
    }
  };
  for (const output of job.finish.designSystem.outputs.filter(tierFile)) {
    const file = path.basename(output.path);
    visit(readJson(path.join(job.finish.designSystem.folder, output.path), output.path), [], file);
  }
  return entries;
}

function collectCrossJobEvidence(jobFolders, evidenceFolder, jobEvidenceOverrides = new Map()) {
  const signoffJobs = [];
  const signedOffJobs = [];
  const gaps = [];
  const gapsNotListed = [];
  const skippedJobs = [];
  for (const jobFolder of jobFolders) {
    const job = readJson(path.join(jobFolder, 'job.json'), 'job.json');
    if (!job.finish) {
      skippedJobs.push({ job: job.id || path.basename(jobFolder), reason: 'job has not reached finish' });
      continue;
    }
    const records = signoffRecords(jobFolder);
    signoffJobs.push({ job: job.id, promote_records: records.length });
    if (records.length > 0) signedOffJobs.push({ job, jobFolder, records });
    const listed = signedOffEntryMap(records);
    for (const gap of catalogGapEntries(job)) {
      const signoffEntry = listed.get(entryKey(gap.file, gap.id));
      const row = {
        job: job.id, file: gap.file, id: gap.id,
        gapFill: typeof signoffEntry?.gapFill === 'string' ? signoffEntry.gapFill : null,
      };
      gaps.push(row);
      if (!signoffEntry || typeof signoffEntry.gapFill !== 'string') gapsNotListed.push(row);
    }
  }
  const signoffs = {
    jobs: signoffJobs,
    skipped_jobs: skippedJobs,
    jobs_with_more_than_one_signoff: signoffJobs.filter(({ promote_records: count }) => count > 1).length,
    job_ids_with_more_than_one_signoff: signoffJobs.filter(({ promote_records: count }) => count > 1).map(({ job }) => job),
  };
  const gapReport = {
    gaps,
    skipped_jobs: skippedJobs,
    gaps_not_listed_at_signoff: gapsNotListed.length,
    gap_entries_not_listed_at_signoff: gapsNotListed,
  };
  const systemFaithful = {
    ...readNamesNotReachingTierZero(signedOffJobs, evidenceFolder, jobEvidenceOverrides),
    skipped_jobs: skippedJobs,
  };
  return { signoffs, gaps: gapReport, systemFaithful };
}

function writeCrossJobEvidence(evidenceFolder, values) {
  for (const [name, value] of [
    ['signoffs.json', values.signoffs], ['gaps.json', values.gaps], ['system-faithful.json', values.systemFaithful],
  ]) writeFileSync(path.join(evidenceFolder, name), `${JSON.stringify(value, null, 2)}\n`);
}

export async function recomputeCrossJobEvidence({ jobFolders, evidenceFolder }) {
  const values = collectCrossJobEvidence(jobFolders, evidenceFolder);
  writeCrossJobEvidence(evidenceFolder, values);
  return values;
}

export async function writeCompleteEvidenceSet({ jobFolders, ...options }) {
  const jobEvidence = await collectJobEvidence(options);
  const job = readJson(path.join(options.jobFolder, 'job.json'), 'job.json');
  const crossJobEvidence = collectCrossJobEvidence(
    jobFolders,
    options.evidenceFolder,
    new Map([[job.id, jobEvidence.report]]),
  );
  writeFileSync(
    path.join(options.evidenceFolder, jobEvidence.file),
    `${JSON.stringify(jobEvidence.report, null, 2)}\n`,
  );
  writeCrossJobEvidence(options.evidenceFolder, crossJobEvidence);
  return jobEvidence.report;
}

function readNamesNotReachingTierZero(signedOffJobs, evidenceFolder, jobEvidenceOverrides) {
  const names = [];
  const sources = [];
  for (const { job, jobFolder, records } of signedOffJobs) {
    const result = readTierZeroOwner(jobFolder, job, null, records);
    const evidenceFile = path.join(evidenceFolder, job.finish.evidenceFile);
    if (!jobEvidenceOverrides.has(job.id) && !existsSync(evidenceFile)) {
      throw new Error(`job ${job.id} evidence ${job.finish.evidenceFile} has not been written yet: finish job ${job.id} first, then recompute the cross-job evidence`);
    }
    const report = jobEvidenceOverrides.get(job.id) ?? readJson(evidenceFile, `job ${job.id} evidence ${job.finish.evidenceFile}`);
    if (!Number.isInteger(report.names_not_reaching_tier_0)) {
      throw new Error(`job ${job.id} evidence ${job.finish.evidenceFile} has no integer names_not_reaching_tier_0 count`);
    }
    if (!Array.isArray(report.names_not_reaching_tier_0_entries)) {
      throw new Error(`job ${job.id} evidence ${job.finish.evidenceFile} has no names_not_reaching_tier_0_entries array`);
    }
    if (report.names_not_reaching_tier_0 !== report.names_not_reaching_tier_0_entries.length) {
      throw new Error(`job ${job.id} evidence ${job.finish.evidenceFile} tier-zero count does not match its entries`);
    }
    sources.push({ job: job.id, owner: result.owner, file: result.file });
    for (const entry of report.names_not_reaching_tier_0_entries) names.push({ job: job.id, ...entry });
  }
  return {
    jobs: signedOffJobs.map(({ job }) => job.id),
    names_not_reaching_tier_0: names.length,
    names_not_reaching_tier_0_entries: names,
    names_not_reaching_tier_0_source: sources,
  };
}

export function jobFoldersUnder(jobsRoot) {
  return readdirSync(jobsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(path.join(jobsRoot, entry.name, 'job.json')))
    .map((entry) => path.join(jobsRoot, entry.name))
    .sort();
}
