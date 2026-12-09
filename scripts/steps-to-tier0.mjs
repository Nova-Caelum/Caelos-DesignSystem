#!/usr/bin/env node

/**
 * Steps to Tier 0. For each value in a catalog recipe: how many alias steps it takes to reach the
 * foundation token (`base.*`) that holds its raw value, and whether a shorter route reaches the same
 * foundation token in every mode, so the swap changes nothing on screen.
 *
 * A step is one alias hop: a value written as `{base.space.px-10}` is 1 step.
 * A shorter route "changes nothing" only when, in every mode, it ends at the same `base.*` token as
 * the current route. Two foundation tokens with equal raw values do not count: a 12px spacing is not
 * a 12px radius. So the shortest route is the foundation token itself when every mode ends there, or
 * else the last token the modes share before they split (the semantic token that switches theme).
 * A semantic token missing from one mode's file cannot be proven either way, so it gets no shorter
 * route. The tool may miss a shortcut; it must never offer one that changes a mode.
 *
 * Advisory: it reports and exits 0. It changes nothing. Whether a skipped token is a deliberate
 * "uses the recipe below" is a person's call; the `usedBy` count shows how many tokens lean on it.
 *
 *   node scripts/steps-to-tier0.mjs controls.shared.button
 *   node scripts/steps-to-tier0.mjs --all --csv out.csv
 *   node scripts/steps-to-tier0.mjs --json overlays.shared.alert
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALIAS = /^\{([^{}]+)\}$/;
const SEMANTIC = /^00-semantic\.([\w-]+)\.tokens\.json$/;
const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'token_catalog');

export const DEFINITION = 'A step is one alias hop; {base.*} is 1 step. A shorter route counts only if it ends at the same base token in every mode.';

function collect(node, prefix, add) {
  for (const [name, child] of Object.entries(node)) {
    if (name.startsWith('$') || !child || typeof child !== 'object') continue;
    const p = prefix ? `${prefix}.${name}` : name;
    if ('$value' in child) add(p, child);
    else collect(child, p, add);
  }
}

/** Reads every `*.tokens.json` in `dir`. Semantic files are kept per mode; the rest are shared. */
export function loadCatalog(dir = DEFAULT_DIR) {
  const shared = new Map();
  const byMode = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.tokens.json')).sort()) {
    const mode = file.match(SEMANTIC)?.[1];
    const rank = file.startsWith('00-foundations') ? 0 : mode ? 1 : Number(file.slice(0, 2)) + 1;
    if (mode && !byMode.has(mode)) byMode.set(mode, new Map());
    const into = mode ? byMode.get(mode) : shared;
    collect(JSON.parse(readFileSync(path.join(dir, file), 'utf8')), '', (p, token) => into.set(p, { token, rank, file }));
  }
  if (!byMode.size) throw new Error(`no 00-semantic.<mode>.tokens.json in ${dir}`);
  const usedBy = new Map();
  for (const tokens of [shared, ...byMode.values()]) {
    for (const [p, { token }] of tokens) {
      const target = aliasOf(token);
      if (!target) continue;
      if (!usedBy.has(target)) usedBy.set(target, new Set());
      usedBy.get(target).add(p);
    }
  }
  return { shared, byMode, modes: [...byMode.keys()].sort(), usedBy };
}

function aliasOf(token) {
  return typeof token.$value === 'string' ? token.$value.match(ALIAS)?.[1] ?? null : null;
}

function lookup(catalog, mode, p) {
  return catalog.byMode.get(mode).get(p) ?? catalog.shared.get(p) ?? null;
}

/** The route from `p` to its foundation token in one mode: `{ route: [p, …, base.x] }` or `{ error, gap }`. */
export function routeIn(catalog, mode, p) {
  const route = [p];
  for (let at = p; ;) {
    const entry = lookup(catalog, mode, at);
    if (!entry) {
      const gap = catalog.modes.some((m) => m !== mode && catalog.byMode.get(m).has(at));
      return { route, error: gap ? `${at} has no ${mode} value` : `${at} does not exist`, gap };
    }
    const next = aliasOf(entry.token);
    if (!next) {
      if (entry.rank === 0) return { route };
      return { route, error: `${at} holds a raw value outside the foundations`, gap: false };
    }
    if (route.includes(next)) return { route: [...route, next], error: `cycle at ${next}`, gap: false };
    route.push(next);
    at = next;
  }
}

/** One value's report: current steps, the shortest route that changes nothing, and what it skips. */
export function reportValue(catalog, p) {
  const routes = catalog.modes.map((mode) => ({ mode, ...routeIn(catalog, mode, p) }));
  const type = (catalog.shared.get(p) ?? lookup(catalog, catalog.modes[0], p))?.token.$type ?? '';
  const ends = Object.fromEntries(routes.map((r) => [r.mode, r.error ? null : r.route.at(-1)]));
  const steps = Math.max(...routes.map((r) => r.route.length - 1));
  const base = { value: p, type, steps, ends, shortest: null, shortestSteps: null, saves: 0, skipped: [] };
  const failed = routes.filter((r) => r.error);
  if (failed.length) {
    const status = failed.every((r) => r.gap) ? 'not-provable' : 'unresolved';
    return { ...base, status, note: failed.map((r) => r.error).join('; ') };
  }
  // The last token every mode's route passes through. Routes share a prefix until a semantic
  // token sends each mode to its own foundation; when every mode ends at one token, that is it.
  const [first, ...rest] = routes.map((r) => r.route);
  let shared = 0;
  while (shared + 1 < first.length && rest.every((r) => r[shared + 1] === first[shared + 1])) shared += 1;
  const shortest = first[shared];
  const shortestSteps = shortest === p ? steps : 1 + Math.max(...routes.map((r) => r.route.length - 1 - shared));
  const saves = steps - shortestSteps;
  const skipped = [...new Set(routes.flatMap((r) => r.route.slice(1, r.route.indexOf(shortest))))]
    .map((name) => ({ name, usedBy: catalog.usedBy.get(name)?.size ?? 0 }));
  return {
    ...base, shortest, shortestSteps, saves, skipped,
    status: saves > 0 ? 'shorter-route' : 'shortest',
    note: saves > 0 ? '' : 'already the shortest route',
  };
}

/** Expands each argument to token paths: a token itself, or every token under a recipe or group. */
export function expand(catalog, names) {
  const all = new Set([...catalog.shared.keys(), ...[...catalog.byMode.values()].flatMap((m) => [...m.keys()])]);
  return names.flatMap((name) => {
    if (all.has(name)) return [name];
    const under = [...all].filter((p) => p.startsWith(`${name}.`)).sort();
    if (!under.length) throw new Error(`no token or recipe named ${name}`);
    return under;
  });
}

/** Every token in the recipe tiers (01 to 05). */
export function recipeTokens(catalog) {
  return [...catalog.shared].filter(([, e]) => e.rank >= 2).map(([p]) => p).sort();
}

export function summarize(rows) {
  const count = (s) => rows.filter((r) => r.status === s).length;
  return {
    values: rows.length,
    shortest: count('shortest'),
    shorterRoute: count('shorter-route'),
    stepsSaved: rows.reduce((n, r) => n + r.saves, 0),
    notProvable: count('not-provable'),
    unresolved: count('unresolved'),
  };
}

const CSV_COLUMNS = ['value', 'type', 'status', 'steps_now', 'shortest_steps', 'saves', 'shortest_route', 'ends', 'skipped_tokens_used_by', 'note'];

export function toCsv(rows) {
  const cell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const lines = rows.map((r) => [
    r.value, r.type, r.status, r.steps, r.shortestSteps ?? '', r.saves, r.shortest ?? '',
    Object.entries(r.ends).map(([m, e]) => `${m}=${e ?? '?'}`).join(' '),
    r.skipped.map((s) => `${s.name}(${s.usedBy})`).join(' '),
    r.note,
  ].map(cell).join(','));
  return `${[CSV_COLUMNS.join(','), ...lines].join('\n')}\n`;
}

function toText(rows, summary) {
  const lines = [DEFINITION, ''];
  for (const r of rows) {
    const head = `${r.value}  ${r.steps} step${r.steps === 1 ? '' : 's'}`;
    if (r.status === 'shorter-route') {
      const skips = r.skipped.map((s) => `${s.name} [used by ${s.usedBy}]`).join(', ');
      lines.push(`${head} -> ${r.shortestSteps} via {${r.shortest}}  (skips ${skips})`);
    } else lines.push(`${head}  ${r.status === 'shortest' ? 'shortest' : `${r.status}: ${r.note}`}`);
  }
  const s = summary;
  lines.push('', `${s.values} values: ${s.shortest} already shortest, ${s.shorterRoute} with a shorter route (${s.stepsSaved} steps saved), ${s.notProvable} not provable, ${s.unresolved} unresolved.`);
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const opts = { dir: DEFAULT_DIR, csv: null, json: false, all: false, names: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--catalog') opts.dir = path.resolve(argv[++i] ?? '');
    else if (a === '--csv') opts.csv = path.resolve(argv[++i] ?? '');
    else if (a === '--json') opts.json = true;
    else if (a === '--all') opts.all = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.names.push(a);
  }
  if (!opts.all && !opts.names.length) throw new Error('name a recipe or token, or pass --all');
  return opts;
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  let catalog;
  let paths;
  try {
    opts = parseArgs(argv);
    catalog = loadCatalog(opts.dir);
    paths = opts.all ? recipeTokens(catalog) : expand(catalog, opts.names);
  } catch (error) {
    process.stderr.write(`steps-to-tier0: ${error.message}\nUsage: node scripts/steps-to-tier0.mjs [--catalog DIR] [--csv FILE] [--json] (--all | <recipe-or-token>...)\n`);
    return 2;
  }
  const rows = paths.map((p) => reportValue(catalog, p));
  const summary = summarize(rows);
  if (opts.csv) writeFileSync(opts.csv, toCsv(rows));
  process.stdout.write(opts.json ? `${JSON.stringify({ definition: DEFINITION, modes: catalog.modes, summary, rows }, null, 2)}\n` : toText(rows, summary));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
