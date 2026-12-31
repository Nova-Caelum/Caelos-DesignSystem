// Generate: tries each drafted card with the reader, the writer and the strict audit. A card that builds lands in recipes/,
// and is committed with its files. A card that does not build changes nothing in the checkout: it stays in the job's
// drafts/ folder, with every reason and the next step for each. So does a card with a low confidence that no person read.
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shrinkKindBaseline } from '../../scripts/check-kinds.mjs';
import { knownComponents, lacksYes } from '../lib/card-needs.mjs';
import { allowancesFile } from '../lib/catalog-files.mjs';
import { camel } from '../lib/card-parts.mjs';
import { inWords, isLow } from '../lib/confirm.mjs';
import { checkDrafts, ENGINE, openBrowser } from '../lib/draft-check.mjs';
import { loadRecipes } from '../lib/recipe.mjs';
import { numberTokens } from '../number-rule/rule.mjs';
import { FOUNDATION, LOG, valueText } from '../number-rule/worker.mjs';

const appExtension = 'app.caelos';
const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const catalogDirectory = path.join(repositoryRoot, 'token_catalog');
const tierFilePattern = /^0[0-5]-.*\.tokens\.json$/u;
// What a landed card changes, and what its commit holds.
const OUTPUT = ['recipes', 'token_catalog', 'generated'];

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${label} could not be read as JSON: ${error.message}; fix ${label} and run generate again`);
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function catalogFiles() {
  const names = readdirSync(catalogDirectory).filter((name) => tierFilePattern.test(name)).sort();
  if (!names.length) fail('the catalog has no tier files; restore token_catalog and run generate again');
  return names.map((name) => {
    const file = path.join(catalogDirectory, name);
    return { file, name, tier: Number.parseInt(name.slice(0, 2), 10), value: readJson(file, name), dirty: false };
  });
}

function entryAt(root, segments) {
  let current = root;
  for (const segment of segments) {
    if (!object(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

export function entryMatches(catalog, segments) {
  return catalog
    .map((input) => ({ input, entry: entryAt(input.value, segments) }))
    .filter(({ entry }) => entry !== undefined);
}

function matchingNewEntryFile(catalog, draft, segments) {
  const candidates = catalog.filter((input) => input.tier === draft.tier && Object.hasOwn(input.value, segments[0]));
  if (candidates.length !== 1) {
    const detail = candidates.length ? `matched ${candidates.map(({ name }) => name).join(', ')}` : 'matched no file';
    fail(`new draft ${draft.entry} ${detail} at tier ${draft.tier}; fix Integrate output so its tier and first path segment select one catalog file`);
  }
  return candidates[0];
}

function installRecipe(entry, recipe) {
  if (!object(entry)) fail('the target catalog entry is not an object; fix the catalog entry and run generate again');
  if (!object(entry.$extensions)) entry.$extensions = {};
  const current = entry.$extensions[appExtension];
  if (current !== undefined && !object(current)) {
    fail(`the target catalog entry has a non-object ${appExtension} extension; fix the catalog entry and run generate again`);
  }
  entry.$extensions[appExtension] = { ...(current ?? {}), ...recipe };
}

function copyJson(value) {
  return JSON.parse(JSON.stringify(value));
}

// Typed token proposals have a variable path depth, unlike component recipes.
// Land on an isolated catalog snapshot. Never accept a caller-supplied filename.
export function landToken(tiers, { path: name, token, sibling, dependencies }, provenance) {
  const catalog = Object.entries(structuredClone(tiers)).map(([file, value]) => {
    if (!tierFilePattern.test(file) || path.basename(file) !== file) fail('invalid tier filename');
    return { name: file, value, tier: Number(file.slice(0, 2)) };
  });
  const segments = name.split('.');
  const parent = segments.slice(0, -1);
  const peers = entryMatches(catalog, sibling.split('.'));
  const input = matchingNewEntryFile(catalog, { entry: name, tier: 1 }, segments);
  const group = entryAt(input.value, parent);
  if (!object(group) || segments.some(s => !/^[A-Za-z][\w-]*$/.test(s) || s in Object.prototype || s === 'prototype') ||
      entryMatches(catalog, segments).length || peers.length !== 1 || peers[0].input !== input ||
      sibling.split('.').slice(0, -1).join('.') !== parent.join('.') ||
      peers[0].entry.$type !== token.$type || token.$value !== '{' + dependencies[1] + '}') {
    fail('invalid or duplicate typed landing');
  }
  const entry = copyJson(token);
  installRecipe(entry, { ...provenance, lifecycle: 'draft', gapFill: 'reference', siblings: [sibling], dependencies: dependencies.slice(1) });
  group[segments.at(-1)] = entry;
  return Object.fromEntries(catalog.map(({ name, value }) => [name, value]));
}

export function writeSnapshot(directory, tiers) {
  writeCatalog(Object.entries(tiers).map(([name, value]) => {
    if (!/^0[0-5]-[\w.-]+\.tokens\.json$/.test(name)) fail('invalid tier filename');
    return { file: path.join(directory, name), value, dirty: true };
  }), { flag: 'wx', flush: true });
}

function writeCatalog(catalog, options) {
  for (const input of catalog.filter(({ dirty }) => dirty)) {
    writeFileSync(input.file, `${JSON.stringify(input.value, null, 2)}\n`, options);
  }
}

function processFailure(result, label, fix) {
  if (result.error) return `${label} could not start: ${result.error.message}; ${fix}`;
  if (result.signal) return `${label} stopped by ${result.signal}; ${fix}`;
  const detail = String(result.stderr || result.stdout || '').trim();
  return `${label} exited ${result.status}${detail ? `: ${detail}` : ''}; ${fix}`;
}

function run(command, args, label, fix) {
  const result = spawnSync(command, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) fail(processFailure(result, label, fix));
  return result;
}

function configuredIdentity() {
  for (const field of ['user.name', 'user.email']) {
    const result = spawnSync('git', ['config', '--get', field], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.status !== 0 || !result.stdout.trim()) {
      fail('git commit identity is not configured; set user.name and user.email, then run generate again');
    }
  }
}

function commitOutput(jobId, ids) {
  run('git', ['add', '--all', '--', ...OUTPUT], 'git add of the landed cards', 'fix the repository index, then run generate again');
  const staged = spawnSync('git', ['diff', '--cached', '--quiet', '--', ...OUTPUT], { cwd: repositoryRoot, encoding: 'utf8' });
  if (staged.status === 0) return;
  if (staged.status !== 1) fail(processFailure(staged, 'git staged output check', 'fix the repository index, then run generate again'));
  configuredIdentity();
  run(
    'git', ['commit', '--only', '-m', `engine: ${jobId} lands ${ids.join(', ')}`, '--', ...OUTPUT],
    'git commit of the landed cards',
    'fix the hook failure or configure user.name and user.email, then run generate again',
  );
}

// The checkout as it is now. The function puts back every byte of the output folders, and the index.
function remember() {
  const read = () => new Map(OUTPUT.flatMap((folder) => readdirSync(path.join(repositoryRoot, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name))).map((file) => [file, readFileSync(file)]));
  const files = read();
  const index = path.resolve(repositoryRoot, run('git', ['rev-parse', '--git-path', 'index'], 'git index path', 'run generate in a Git checkout').stdout.trim());
  const staged = readFileSync(index);
  return () => {
    for (const [file, bytes] of read()) {
      if (!files.has(file)) rmSync(file);
      else if (!bytes.equals(files.get(file))) writeFileSync(file, files.get(file));
    }
    for (const [file, bytes] of files) if (!existsSync(file)) writeFileSync(file, bytes);
    writeFileSync(index, staged);
  };
}

// An entry that still builds a component from an older recipe (`kind`): its card takes that place. The rest of the entry
// stays, because it can hold a decision.
function giveWayToCard(root, id) {
  const holder = readdirSync(path.join(root, 'token_catalog')).filter((name) => tierFilePattern.test(name)).map((name) => path.join(root, 'token_catalog', name))
    .map((file) => ({ file, value: JSON.parse(readFileSync(file, 'utf8')) }))
    .find(({ value }) => entryAt(value, id.split('.'))?.$extensions?.[appExtension]?.kind !== undefined);
  if (!holder) return false;
  delete entryAt(holder.value, id.split('.')).$extensions[appExtension].kind;
  writeFileSync(holder.file, `${JSON.stringify(holder.value, null, 2)}\n`);
  // The list of older recipes has one line for each entry.
  const listFile = path.join(root, 'token_catalog/older-recipes.json');
  const lines = readFileSync(listFile, 'utf8').split('\n');
  const at = lines.findIndex((line) => line.trimStart().startsWith(`${JSON.stringify(id)}: `));
  if (at >= 0) {
    const [, start, listed, comma] = /^(\s*"[^"]+": )(\{.*\})(,?)$/u.exec(lines[at]);
    const { card, fields, ...rest } = JSON.parse(listed);
    lines[at] = `${start}${JSON.stringify({ fields: fields.filter((field) => field !== 'kind'), ...rest })}${comma}`;
    writeFileSync(listFile, lines.join('\n'));
  }
  return true;
}

const holds = (text, id) => new RegExp(`\\b(?:component|isVariantOf):\\s*["']?${id.replaceAll('.', '\\.')}(?![\\w.-])`, 'u').test(text);
// A card after the cards that it holds.
export function innerFirst(cards) {
  const placed = new Set();
  const place = (card) => (placed.has(card) ? [] : [
    ...(placed.add(card), cards.filter((other) => holds(card.card, other.id)).flatMap(place)), card]);
  return cards.flatMap(place);
}

// What the screen shows on a line of the card that is still open. The model wrote it down as a gap.
function shownAt(message, gaps) {
  const found = gaps.find(({ line, shown }) => shown && message.startsWith(`${line.replace(/^fixed\.anatomy\./u, '')
    .replace(/^fixed\.rules\.([^.]+)\./u, 'rule $1: ').replace(/\.([^.]+)$/u, ': $1')} `));
  return found && { shown: found.shown, ...(found.source && { source: found.source }) };
}

const sentence = (text) => `${text.replace(/\.$/u, '')}.`;
// The model says it in one or more sentences of its own.
export const onScreen = ({ shown, source }) => (shown ? ` On the screen: ${shown.replace(/\.$/u, '')}${source ? ` (${source})` : ''}.` : '');
export const reasonLine = ({ message, shown, source, next }) => `${sentence(message)}${onScreen({ shown, source })} Next: ${sentence(next)}`;

function keepDraft(jobFolder, platform, { id, card, gaps, confidence }, reasons, yes) {
  const file = path.join('drafts', `${id}.yaml`);
  mkdirSync(path.join(jobFolder, 'drafts'), { recursive: true });
  writeFileSync(path.join(jobFolder, file), [
    `# A draft of ${id} for ${platform}. It does not land, because:`, ...reasons.map((reason) => `# - ${reasonLine(reason).replace(/\s+/gu, ' ')}`),
    ...(yes ? [`# When you add this card by hand, add its yes to ${allowancesFile} too: ${JSON.stringify(yes)}`] : []), '', card,
  ].join('\n'));
  return { id, file, reasons, gaps, confidence };
}

// The rows without a component of a card on this platform. Each says why, and what a person can do.
function gapOf({ id, name, needs, status, platform }, problem, waits) {
  const [reason, next] = {
    'other-platform': [`${id} has a card for the other platform only`, 'Decide if that card serves both platforms, or if this platform gets a component with its own id'],
    new: [`${name} is not in the design system, and the answer was not now`, 'Answer new:<id> or reuse:<id> when you want a component for it'],
    'no-card': [`${id} has no card. ${problem}`, 'Read the reason, then run Integrate again or write the card'],
    'has-card': [`${id} has a card that is not built for ${platform} yet: ${waits}`, 'Decide or write what that card waits for'],
  }[status];
  return { id, ...(name && { name }), needs, reason, next };
}

// What the card says to a reader that sees only the page: its role, and the prop that its name comes from.
function spoken({ slots, fixed: { accessibility: { role, ...names } = {} } }) {
  const nameFrom = [names['aria-label'], names['aria-labelledby']].find((word) => typeof word === 'string' && Object.hasOwn(slots, word));
  return { ...(role && { role }), ...(nameFrom && { nameFrom: camel(nameFrom) }) };
}

// The file with the behavior of a card. Its component needs the prop `behavior` from the app.
function behaviorOf(id) {
  const file = `src/behavior/${id}.ts`;
  return existsSync(path.join(repositoryRoot, file)) ? { behavior: file } : {};
}

// From the build itself, the cards of this platform: `components` { id, component, role, nameFrom, behavior }, and why a
// card waits.
function builtCards(jobId, platform) {
  const out = mkdtempSync(path.join(tmpdir(), 'caelos-generate-'));
  try {
    const { stdout } = run(
      process.execPath, [path.join(repositoryRoot, 'scripts/generate-components.mjs'), '--job', jobId, '--out', out],
      'component build', 'fix the component build, then run generate again',
    );
    const { written, notBuilt } = JSON.parse(stdout).cards;
    const { cards } = loadRecipes(path.join(repositoryRoot, 'recipes'));
    const here = (card) => card.platform === platform;
    return {
      components: written.filter(here).map(({ card, name }) => ({ id: card, component: name, ...spoken(cards.get(card)), ...behaviorOf(card) })),
      waits: new Map(notBuilt.filter(here).map(({ card, reason }) => [card, reason])),
    };
  } finally { rmSync(out, { recursive: true, force: true }); }
}

// The files of one landed card, for a reader that must know what this job wrote.
const filesOf = (platform, id, component) => [`recipes/${id}.yaml`, ...['css', 'tsx']
  .map((extension) => `generated/components/${platform}/${component}.${extension}`).filter((file) => existsSync(path.join(repositoryRoot, file)))];

// What the number rule did to the numbers of the cards that landed, for the report: each new token, and each number that took a
// near one, with the `value` of its token. The log says which tokens this job added, so a second run says it too.
function ruledNumbers(jobId, numbers) {
  const [foundations, log] = [FOUNDATION, LOG].map((file) => readJson(path.join(repositoryRoot, file), file));
  const values = new Map(numberTokens(foundations, log).map((token) => [token.name, valueText(token)]));
  const row = (id, { field, typed, decision, token, nearest, distance }) => ({ id, field, typed, decision, token, value: values.get(token), nearest, distance });
  const added = log.filter(({ agent, session, decision }) => agent === ENGINE && session === jobId && decision === 'add');
  const near = numbers.filter(({ decision, distance }) => decision === 'link' && distance);
  return [...added.map((line) => row(line.card, line)), ...near.map((number) => row(number.id, number))];
}

export async function generate(jobFolder) {
  const [job, decisions, integrate] = ['job.json', 'card-decisions.json', 'integrate.json']
    .map((name) => readJson(path.join(jobFolder, name), name));
  const { platform, rows } = decisions;
  for (const [name, { jobId }] of Object.entries({ 'integrate.json': integrate, 'card-decisions.json': decisions })) {
    if (jobId !== job.id) fail(`${name} is of job ${JSON.stringify(jobId)}, not ${job.id}; run that step again`);
  }
  const answers = new Map(integrate.rows.map((row) => [row.id, row]));
  const unanswered = rows.filter(({ id, status }) => status === 'no-card' && !answers.has(id)).map(({ id }) => id);
  if (unanswered.length) fail(`integrate.json has no answer for ${unanswered.join(', ')}; run Integrate again`);
  const needsOf = new Map(rows.map(({ id, needs }) => [id, needs]));
  const cards = innerFirst(integrate.rows.filter(({ card }) => card));
  const design = knownComponents(repositoryRoot);
  const allowances = readJson(path.join(repositoryRoot, allowancesFile), allowancesFile);
  const resultFile = path.join(jobFolder, 'generated-components.json');
  const ours = new Set(existsSync(resultFile) ? readJson(resultFile, 'generated-components.json').landed.map(({ id }) => id) : []);
  const landed = [];
  const drafts = [];
  const placed = [];
  const restore = cards.length ? remember() : undefined;
  let built;
  try {
    const browser = cards.length ? await openBrowser() : undefined;
    try {
      for (const answer of cards) {
        const { id, card, gaps } = answer;
        const beside = integrate.rows.map((row) => row.id).filter((other) => other !== id && !landed.some((done) => done.id === other));
        const { tier, yes } = rows.find((row) => row.id === id) ?? {};
        const isNew = lacksYes(id, design, allowances);
        const entry = isNew && yes && { component: id, ...yes };
        const { lines, builds, numbers, writes } = await checkDrafts({
          root: repositoryRoot, platform, drafts: [{ id, card, tier }], browser, beside, session: job.id });
        // Integrate found nothing wrong in this card but a typed value. So it is wrong now because of a card that it holds, which came later.
        // A rewind to Integrate would draft that landed card again too, and write over it.
        const later = landed.find((done) => holds(card, done.id));
        const nextOf = ({ kind, wrong, next }) => (wrong && kind !== 'RAW' && later
          ? `The card of ${later.id} landed after this one was written. Correct this one by hand, and add it as recipes/${id}.yaml` : next);
        const reasons = lines.map((line) => ({ message: line.message, next: nextOf(line), waitsFor: line.waitsFor, ...shownAt(line.message, gaps) }));
        if (isNew && !yes) reasons.push({ message: `${id} is new to the design system, and no person said yes to it`, next: `Rewind to kind-gate, and answer new:${id}`, waitsFor: 'decision' });
        // After Daniel's yes to a number, the card of the model builds too. The one that a person added stays.
        const there = path.join(repositoryRoot, 'recipes', `${id}.yaml`);
        if (!ours.has(id) && existsSync(there) && readFileSync(there, 'utf8') !== writes[0]?.text) {
          reasons.push({ message: `recipes/${id}.yaml is there already, and this job did not write it`, next: 'Correct that card until it builds', waitsFor: 'decision' });
        }
        // Integrate asks nothing about a card that waits, so a low card can come here without an answer.
        const byHand = `Read the card, correct it, and add it as recipes/${id}.yaml`;
        if (answer.answer === 'draft') reasons.push({ message: 'You asked to keep it as a draft', next: byHand, waitsFor: 'decision' });
        else if (answer.answer !== 'land' && isLow(answer.confidence)) {
          reasons.push({ message: `No person has read this card. ${inWords(answer.confidence).sentence}`, next: byHand, waitsFor: 'reading' });
        }
        if (reasons.length || !builds.includes(id)) {
          drafts.push(keepDraft(jobFolder, platform, answer, reasons, entry));
          continue;
        }
        for (const { file, text } of writes) writeFileSync(path.join(repositoryRoot, file), text);
        placed.push(...numbers);
        giveWayToCard(repositoryRoot, id);
        if (entry) {
          allowances.push(entry);
          writeFileSync(path.join(repositoryRoot, allowancesFile), `${JSON.stringify(allowances, null, 2)}\n`);
        }
        landed.push({ id, needs: needsOf.get(id) ?? [], gaps });
      }
    } finally { await browser?.close(); }
    if (landed.length) {
      shrinkKindBaseline(repositoryRoot);
      run('npm', ['run', 'build:all'], 'npm run build:all', 'fix the build failure, then run generate again');
      commitOutput(job.id, landed.map(({ id }) => id));
    }
    built = builtCards(job.id, platform);
  } catch (error) {
    restore?.();
    throw error;
  }
  const { components, waits } = built;
  const componentOf = new Map(components.map(({ id, component }) => [id, component]));
  const result = {
    jobId: job.id,
    platform,
    landed: landed.map((row) => ({ ...row, component: componentOf.get(row.id), files: filesOf(platform, row.id, componentOf.get(row.id)) })),
    // A card that a person added to recipes/ since is no draft any more.
    drafts: drafts.filter(({ id }) => !componentOf.has(id)).map((draft) => ({ ...draft, needs: needsOf.get(draft.id) ?? [] })),
    numbers: ruledNumbers(job.id, placed),
    gaps: rows.filter(({ id }) => !componentOf.has(id) && !answers.get(id)?.card).map((row) => gapOf({ ...row, platform }, answers.get(row.id)?.problem, waits.get(row.id))),
    components,
    needComponents: rows.flatMap(({ id, needs }) => needs.map((need) => ({ need, id, ...(componentOf.has(id) && { component: componentOf.get(id) }) }))),
  };
  writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const flag = process.argv.indexOf('--job');
    if (process.argv[2] !== 'generate' || flag < 0 || !process.argv[flag + 1]) fail('usage: generate.mjs generate --job <folder>; pass the generate step and its job folder');
    await generate(path.resolve(process.argv[flag + 1]));
  } catch (error) {
    console.error(`generate: ${error.message}`);
    console.error('Fix the named cause, then run generate again.');
    process.exitCode = 1;
  }
}
