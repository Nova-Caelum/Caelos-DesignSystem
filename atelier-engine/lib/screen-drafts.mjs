// The one predicate for "the job's screen depends on these drafts" (CLS-168,
// orchestrator ruling 2026-12-16). The finish evidence, the promote script and
// the job-level K15 check all read it from here.
//
// The job's screen is its declared target files and the app files its run
// changed (job.targets and job.finish.app.outputs). Its gap rows are the rows of
// the gap-repair sign-off (token_catalog/gap-repair.signoff.json) whose
// occurrence is in a screen file, or every row when the job wrote that file.
//
// The screen depends on each catalog entry its bindings resolve to:
//   - the entries the job drafted itself (draftedBy is the job id);
//   - the entries each gap row binds (role and Tier 0), and the entries whose
//     gaps list holds the row's digest;
//   - and every entry those reference ({path} in $value, or the members of a
//     group), down to Tier 0.
//
// The job is drafting, and takes the promote route, when it drafted an entry,
// or when an entry its screen depends on is still a draft at the design-system
// merge or was promoted since the design base (it carries a draftedBy stamp and
// was not promoted at the base). The entries still draft at the merge are the
// job's draft catalog entries, and the job passes only when there are none. A
// job whose screen depends on no draft is signed off state by state
// (atelier-engine/lib/state-signoff.mjs).

export const GAP_REPAIR_SIGNOFF = 'token_catalog/gap-repair.signoff.json';
const reference = /\{([\w-]+(?:\.[\w-]+)*)\}/g;

// Every node of a tier file that carries app.caelos metadata or a $value.
export function catalogEntries(file, tier) {
  const entries = [];
  const visit = (value, keys) => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(child, [...keys, String(index)]));
      return;
    }
    if (!value || typeof value !== 'object') return;
    const metadata = value.$extensions?.['app.caelos'];
    const token = Object.hasOwn(value, '$value');
    if (metadata || token) entries.push({ file, id: keys.join('.'), metadata: metadata ?? {}, token, value: value.$value });
    for (const [key, child] of Object.entries(value)) {
      if (key !== '$extensions') visit(child, [...keys, key]);
    }
  };
  visit(tier, []);
  return entries;
}

export function occurrenceFile(occurrence) {
  return typeof occurrence === 'string' ? /^[a-z]+:(.+):\d+:\d+$/.exec(occurrence)?.[1] ?? null : null;
}

function screenFiles(job) {
  return new Set([
    ...(Array.isArray(job.targets) ? job.targets : []),
    ...(job.finish?.app?.outputs ?? []).map((output) => output?.path),
  ].filter((file) => typeof file === 'string' && file));
}

function screenGapRows(job, gapRepair, wroteSignoff) {
  if (!Array.isArray(gapRepair?.gaps)) return [];
  if (wroteSignoff) return gapRepair.gaps;
  const files = screenFiles(job);
  return gapRepair.gaps.filter((gap) => files.has(occurrenceFile(gap.occurrence)));
}

export const rowBindings = (rows) => rows
  .flatMap((row) => (row.bindings ?? []).flatMap(({ role, tier0 }) => [role, tier0]))
  .filter((id) => typeof id === 'string' && id);

function references(value) {
  if (typeof value === 'string') return [...value.matchAll(reference)].map(([, id]) => id);
  if (Array.isArray(value)) return value.flatMap(references);
  if (value && typeof value === 'object') return Object.values(value).flatMap(references);
  return [];
}

export function screenDrafts({
  job, catalog, baseCatalog = null, gapRepair = null, wroteSignoff = false,
}) {
  const byId = new Map();
  for (const entry of catalog) byId.set(entry.id, [...(byId.get(entry.id) ?? []), entry]);
  const rows = screenGapRows(job, gapRepair, wroteSignoff);
  const digests = new Set(rows.map((row) => row.digest));
  const own = catalog.filter((entry) => entry.metadata.draftedBy === job.id);
  const pending = [
    ...own.map(({ id }) => id),
    ...rowBindings(rows),
    ...catalog.filter(({ metadata }) => metadata.gaps?.some((digest) => digests.has(digest))).map(({ id }) => id),
  ];
  const ids = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (ids.has(id)) continue;
    ids.add(id);
    const entries = byId.get(id);
    if (entries) pending.push(...entries.flatMap((entry) => references(entry.value)));
    else pending.push(...catalog.filter((entry) => entry.id.startsWith(`${id}.`)).map((entry) => entry.id));
  }
  const dependencies = catalog.filter((entry) => ids.has(entry.id));
  const drafts = dependencies.filter((entry) => entry.metadata.lifecycle === 'draft');
  const promotedAtBase = new Set((baseCatalog ?? [])
    .filter((entry) => entry.metadata.lifecycle === 'promoted').map((entry) => entry.id));
  const promotedSinceBase = baseCatalog ? dependencies.filter((entry) => entry.metadata.lifecycle === 'promoted'
    && entry.metadata.draftedBy && !promotedAtBase.has(entry.id)) : [];
  return {
    rows,
    dependencies,
    drafts: drafts.map(({ file, id }) => ({ file, id })),
    drafting: own.length > 0 || drafts.length > 0 || promotedSinceBase.length > 0,
  };
}
