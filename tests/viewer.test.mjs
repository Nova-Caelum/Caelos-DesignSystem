import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classOf } from '../atelier-engine/lib/card-parts.mjs';
import { loadCatalog, loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import { materialRecipe } from '../src/material-preset.mjs';
import { readManifest } from '../scripts/figma-reference/manifest.mjs';
import { answerForGithub } from '../viewer/check-viewer.mjs';
import { chrome } from './helpers/drawn-cards.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtureRoot = path.join(root, 'tests/fixtures/viewer');
const skipLine = "build:viewer: skipped in candidate mode (the PR's own catalog is built by the viewer test in the unit workflow)";
const environment = { ...process.env };
delete environment.NODE_TEST_CONTEXT;
delete environment.CAELOS_CATALOG_GIT_ROOT;
let workspace;
let result;
let html = '';
let css = '';
let javascript = '';
let liveResult;
let liveGeneration;
let liveHtml = '';
let catalogGitRoot;
let catalogRevision;

function run(command, arguments_, options = {}) {
  return spawnSync(command, arguments_, {
    cwd: root,
    encoding: 'utf8',
    ...options,
    env: { ...environment, ...options.env },
  });
}

function catalogOptions(options = {}) {
  return {
    ...options,
    env: { ...options.env, CAELOS_CATALOG_GIT_ROOT: catalogGitRoot, CAELOS_CHECK_ENGINE_ONLY: 'engine-identity-match.test.mjs' },
  };
}

function materializeFixtures(source, target) {
  mkdirSync(target, { recursive: true });
  for (const file of readdirSync(source).filter((name) => name.endsWith('.fixture.json')).sort()) {
    copyFileSync(path.join(source, file), path.join(target, file.replace('.fixture.json', '.tokens.json')));
  }
}

function countLifecycleDrafts(value) {
  if (!value || typeof value !== 'object') return 0;
  const own = value.$extensions?.['app.caelos']?.lifecycle === 'draft' ? 1 : 0;
  return own + Object.values(value).reduce((sum, child) => sum + countLifecycleDrafts(child), 0);
}

function repositoryAt(directory, { remote = true } = {}) {
  mkdirSync(directory, { recursive: true });
  for (const arguments_ of [
    ['init', '-q'],
    ['config', 'gc.auto', '0'],
    ['config', 'maintenance.auto', 'false'],
    ['config', 'user.email', 'viewer@example.test'],
    ['config', 'user.name', 'Viewer Test'],
  ]) {
    const command = run('git', arguments_, { cwd: directory });
    assert.equal(command.status, 0, command.stderr);
  }
  writeFileSync(path.join(directory, 'README.md'), 'viewer test repository\n');
  for (const arguments_ of [['add', 'README.md'], ['commit', '-qm', 'fixture']]) {
    const command = run('git', arguments_, { cwd: directory });
    assert.equal(command.status, 0, command.stderr);
  }
  if (remote) {
    const command = run('git', ['remote', 'add', 'origin', 'https://github.com/example/catalog'], { cwd: directory });
    assert.equal(command.status, 0, command.stderr);
  }
  return run('git', ['rev-parse', 'HEAD'], { cwd: directory }).stdout.trim();
}

function unpackCandidate(folder) {
  const candidate = path.join(folder, 'candidate-tree');
  const skipped = new Set(['.git', 'node_modules', 'dist']);
  cpSync(root, candidate, {
    recursive: true,
    filter: (source) => !skipped.has(path.basename(source)),
  });
  return candidate;
}

function baseArguments(folder, candidate) {
  const head = run('git', ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.status === 0) return ['--base', head.stdout.trim(), '--git-root', root];
  const base = path.join(folder, 'candidate-base');
  cpSync(candidate, base, { recursive: true });
  const git = (...arguments_) => {
    const command = run('git', [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'user.name=viewer-test',
      '-c', 'user.email=viewer@example.test',
      ...arguments_,
    ], { cwd: base });
    assert.equal(command.status, 0, command.stderr || command.stdout);
    return command.stdout.trim();
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  return ['--base', git('rev-parse', 'HEAD'), '--git-root', base];
}

function sourcePathAtLine(source, lineNumber) {
  const stack = [];
  const lines = source.split('\n');
  for (let index = 0; index < lineNumber; index += 1) {
    const match = /^(\s*)"((?:\\.|[^"\\])+)"\s*:/u.exec(lines[index]);
    if (!match) continue;
    const indent = match[1].length;
    while (stack.at(-1)?.indent >= indent) stack.pop();
    stack.push({ indent, key: JSON.parse(`"${match[2]}"`) });
  }
  return stack.map(({ key }) => key);
}

function sourceLinks(document) {
  return [...document.matchAll(/<a href="([^"]+)"(?: [^>]*)?>/gu)]
    .map((match) => match[1])
    .filter((href) => /\/token_catalog\/[^#]+#L\d+$/u.test(href));
}

function tokenSourceLinks(document) {
  return [...document.matchAll(/<a href="([^"]+)" data-token-path="([^"]+)"/gu)]
    .map(([, link, tokenPath]) => ({ link, tokenPath }));
}

function cardSourceLinks(document) {
  const cards = cardMarkup(document).filter((card) => /<p class="source-line">Source: <a href="[^"]+" data-source-path="[^"]+"/u.test(card));
  return cards.map((card) => {
    const match = /<p class="source-line">Source: <a href="([^"]+)" data-source-path="([^"]+)"/u.exec(card);
    assert.ok(match, `card lacks an attributed source link: ${card.slice(0, 160)}`);
    return { link: match[1], sourcePath: match[2] };
  });
}

function cardMarkup(document) {
  return document.match(/<article class="state-card"[^>]*>[\s\S]*?<\/article>/gu) ?? [];
}

function rowsIn(document) {
  return [...document.matchAll(/<section[^>]+data-family="([^"]+)"[^>]*>[\s\S]*?<\/section>/gu)]
    .map(([markup, path]) => ({ path, markup, cards: cardMarkup(markup) }));
}

function tierMarkup(file) {
  return liveHtml.split(`data-tier-file="${file}"`)[1]?.split('data-tier-file=')[0] ?? '';
}

function catalogTokens(node, prefix = []) {
  if (!node || typeof node !== 'object') return [];
  if (Object.hasOwn(node, '$value')) return [{ path: prefix.join('.'), node }];
  return Object.entries(node).filter(([key]) => !key.startsWith('$'))
    .flatMap(([key, value]) => catalogTokens(value, [...prefix, key]));
}

const liveDocuments = readdirSync(path.join(root, 'token_catalog'))
  .filter((file) => /^0[0-6]-.*\.tokens\.json$/u.test(file)).sort()
  .map((file) => ({ file, document: JSON.parse(readFileSync(path.join(root, 'token_catalog', file), 'utf8')) }));
const tierOneManifest = await readManifest('tier-1');
const tierTwoManifest = await readManifest('tier-2');
const figmaManifests = new Map([['01-primitives.tokens.json', tierOneManifest], ['02-controls.tokens.json', tierTwoManifest]]);
const tierOneFamilies = tierOneManifest.categories.flatMap((category) => category.families);

function manifestCards(family) {
  return (family.items ?? []).flatMap((item) => item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : []);
}

function tierOneRow(name) {
  const row = rowsIn(tierMarkup('01-primitives.tokens.json'))
    .find(({ markup }) => markup.includes(`data-figma-family="${name}"`));
  assert.ok(row, `missing ${name}`);
  return row;
}

function liveRecords() {
  return liveDocuments.filter(({ file }) => !file.startsWith('00')).flatMap(({ file, document }) =>
    Object.entries(document).filter(([key]) => !key.startsWith('$')).flatMap(([rootName, rootNode]) =>
      Object.entries(rootNode).filter(([key]) => !key.startsWith('$')).flatMap(([category, entries]) =>
        Object.entries(entries).filter(([key]) => !key.startsWith('$')).map(([name, node]) => ({
          file, name, node, path: `${rootName}.${category}.${name}`, category: `${rootName}.${category}`,
          tokens: catalogTokens(node, [rootName, category, name]),
        })))));
}

// The entries that the viewer draws on their own tier page: a written desktop card, or a component of the older route.
function generatedEntries() {
  const folder = path.join(workspace, 'live-generated/components');
  const older = readdirSync(folder).filter((file) => file.endsWith('.tsx')).flatMap((file) =>
    [...readFileSync(path.join(folder, file), 'utf8').matchAll(/data-entry="([^"]+)"/gu)].map((match) => match[1]));
  const written = liveGeneration.cards.written.filter(({ card, platform }) => platform === 'desktop' && !card.startsWith('primitives.'));
  return new Set([...older, ...written.map(({ card }) => card)]);
}

function assertLinkResolves(link, catalogFolder) {
  const match = /\/token_catalog\/([^#]+)#L(\d+)$/u.exec(link);
  assert.ok(match, `source link is not resolved: ${link}`);
  const [, file, lineText] = match;
  const line = Number.parseInt(lineText, 10);
  const source = readFileSync(path.join(catalogFolder, file), 'utf8');
  const linkedPath = sourcePathAtLine(source, line);
  assert.ok(linkedPath.length >= 3, `${file}:L${line} does not identify a family or token path`);
  return linkedPath;
}

before(() => {
  workspace = mkdtempSync(path.join(tmpdir(), 'caelos-viewer-test-'));
  const catalog = path.join(workspace, 'token_catalog');
  const generated = path.join(workspace, 'generated/components');
  const out = path.join(workspace, 'dist');
  materializeFixtures(fixtureRoot, catalog);
  catalogGitRoot = path.join(workspace, 'catalog-repository');
  catalogRevision = repositoryAt(catalogGitRoot);

  const generation = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', catalog,
    '--templates', path.join(root, 'templates'),
    '--out', generated,
  ]);
  assert.equal(generation.status, 0, generation.stderr);

  result = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', generated,
    '--out', out,
    '--now', '2026-11-26T00:00:00.000Z',
  ], catalogOptions());
  if (result.status === 0) {
    html = readFileSync(path.join(out, 'index.html'), 'utf8');
    css = readFileSync(path.join(out, 'app.css'), 'utf8');
    javascript = readFileSync(path.join(out, 'app.js'), 'utf8');
  }

  const generatedLive = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', path.join(root, 'token_catalog'),
    '--templates', path.join(root, 'templates'),
    '--out', path.join(workspace, 'live-generated/components'),
    '--job', 'viewer-test',
  ]);
  assert.equal(generatedLive.status, 0, generatedLive.stderr || generatedLive.stdout);
  liveGeneration = JSON.parse(generatedLive.stdout);

  liveResult = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', path.join(root, 'token_catalog'),
    '--generated', path.join(workspace, 'live-generated/components'),
    '--out', path.join(workspace, 'live-dist'),
  ], catalogOptions());
  if (liveResult.status === 0) liveHtml = readFileSync(path.join(workspace, 'live-dist/index.html'), 'utf8');
});

after(() => {
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

function assertBuildPassed() {
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('(a) the built viewer has one page per tier file', () => {
  assertBuildPassed();
  const expected = readdirSync(fixtureRoot)
    .filter((name) => name.endsWith('.fixture.json'))
    .map((name) => name.replace('.fixture.json', '.tokens.json'))
    .sort();
  const actual = [...html.matchAll(/data-tier-file="([^"]+)"/gu)].map((match) => match[1]).sort();
  assert.deepEqual(actual, expected);
});

test('(b) Button has a live attributed button for every state', () => {
  assertBuildPassed();
  const family = html.match(/<section[^>]+data-family="controls\.shared\.Button"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const states = [...family.matchAll(/data-state-card="([^"]+)"/gu)].map((match) => match[1]);
  assert.match(family, /data-states="\[&quot;default&quot;,&quot;hover&quot;,&quot;pressed&quot;,&quot;success&quot;,&quot;focus&quot;,&quot;disabled&quot;\]"/u);
  assert.deepEqual(states, ['default', 'hover', 'pressed', 'success', 'focus', 'disabled']);
  assert.equal((family.match(/<button\b[^>]*data-entry="controls\.shared\.Button"/gu) ?? []).length, states.length);
  assert.match(family, /data-events-click="0"/u);
  assert.match(family, /data-events-key="0"/u);
  assert.match(family, /data-event-readout="true"/u);
});

test('(c) every Button card lists token path, value and tier', () => {
  assertBuildPassed();
  const family = html.match(/<section[^>]+data-family="controls\.shared\.Button"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const cards = family.split(/data-state-card=/u).slice(1);
  assert.equal(cards.length, 6);
  for (const card of cards) {
    assert.match(card, /data-token-path="controls\.shared\.Button\.foreground"/u);
    assert.match(card, /data-token-value="\{primitives\.shared\.typography\.tone\.default\}"/u);
    assert.match(card, /data-token-tier="2"/u);
  }
});

test('(d) the first screen counts lifecycle drafts, never status drafts', () => {
  assertBuildPassed();
  const expected = readdirSync(fixtureRoot)
    .filter((name) => name.endsWith('.fixture.json'))
    .map((name) => JSON.parse(readFileSync(path.join(fixtureRoot, name), 'utf8')))
    .reduce((sum, document) => sum + countLifecycleDrafts(document), 0);
  const button = html.match(/<section[^>]+data-family="controls\.shared\.Button"[\s\S]*?<\/section>/u)?.[0] ?? '';
  assert.match(html, new RegExp(`data-draft-count="${expected}"`, 'u'));
  assert.match(button, /data-lifecycle="promoted"/u);
  assert.doesNotMatch(button, /data-lifecycle="draft"/u);
});

test('(e) the first screen shows the oldest age and all generator gaps', () => {
  assertBuildPassed();
  assert.match(html, /data-oldest-draft-days="56"/u);
  assert.match(html, /data-gap-count="2"/u);
});

test('(f) state cards wrap uniformly at a catalog-token width without a column cap', () => {
  assertBuildPassed();
  const rule = css.match(/\.state-cards\s*\{([^}]*)\}/su)?.[1] ?? '';
  const columns = rule.match(/grid-template-columns:\s*([^;]+);/u)?.[1].trim() ?? '';
  assert.equal(columns, 'repeat(auto-fill, calc(var(--sys-space-grid-column-min) + var(--base-space-px-20)))');
  assert.doesNotMatch(rule, /max-width|overflow-x/u);

  const cardRule = css.match(/\.state-card\s*\{([^}]*)\}/su)?.[1] ?? '';
  const minWidths = [...cardRule.matchAll(/min-width:\s*([^;]+);/gu)].map((match) => match[1].trim());
  assert.deepEqual(minWidths, ['calc(var(--sys-space-grid-column-min) + var(--base-space-px-20))']);
  assert.match(cardRule, /align-content:\s*start/u);
  assert.match(cardRule, /overflow-wrap:\s*normal/u);
  // Rendered equal widths, full non-final rows and page containment are checked
  // at each viewport by viewer-layout.check.mjs and viewer-browser.check.mjs.
});

test('(g) skipped live entries are named with generator reasons', () => {
  assertBuildPassed();
  assert.match(html, /not generated: missing or empty required field &quot;layerOrder&quot;/u);
  assert.match(html, /not generated: no template for kind &quot;viewer-fixture-unknown&quot;/u);
});

test('(swatches a) a colour-token family without a component shows swatches instead of not generated', () => {
  assertBuildPassed();
  const family = html.match(/<section[^>]+data-family="base\.color"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const swatches = family.match(/<[^>]+\bdata-swatch(?:="[^"]*")?[^>]*>/gu) ?? [];
  assert.equal(swatches.length, 1);
  assert.doesNotMatch(family, /not generated/u);
});

test('(swatches b) every swatch uses a generated token custom property', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const customProperties = new Set(
    [...readFileSync(path.join(root, 'generated/tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+)\s*:/gmu)]
      .map((match) => match[1]),
  );
  const swatches = liveHtml.match(/<[^>]+\bdata-swatch(?:="[^"]*")?[^>]*>/gu) ?? [];
  assert.ok(swatches.length > 0);
  for (const swatch of swatches) {
    const tokenPath = /\bdata-token-path="([^"]+)"/u.exec(swatch)?.[1];
    const customProperty = /\bstyle="[^"]*background:\s*var\((--[\w-]+)\)[^"]*"/u.exec(swatch)?.[1];
    assert.ok(tokenPath, `swatch is missing its token path: ${swatch}`);
    assert.ok(customProperty, `swatch for ${tokenPath} does not use background: var(--NAME)`);
    assert.ok(customProperties.has(customProperty), `${customProperty} for ${tokenPath} is not declared in generated/tokens.css`);
  }
});

test('(swatches c) a non-colour token has its own drawn gap with formatted value', () => {
  assertBuildPassed();
  const family = html.match(/<section[^>]+data-family="base\.space"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const card = cardMarkup(family).find((card) => /data-state-card="repeat"/u.test(card));
  assert.ok(card);
  assert.match(card, /data-specimen="gap" data-token-path="base\.space\.repeat"/u);
  assert.match(card, /<code>1px<\/code>/u);
  assert.doesNotMatch(card, /not generated|data-swatch/u);
});

test('(attack) a tier > 0 record without $extensions is labelled incomplete', () => {
  assertBuildPassed();
  assert.match(html, /data-family="overlays\.shared\.IncompleteRecord"[\s\S]*?incomplete record/u);
});

test('a real tier 0 token carries its promoted lifecycle onto its own card', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const family = liveHtml.match(/<section[^>]+data-family="base\.color"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const card = family.match(/<article[^>]+data-state-card="chrome"[\s\S]*?<\/article>/u)?.[0] ?? '';
  assert.match(card, /data-lifecycle="promoted"/u);
  assert.match(card, /Lifecycle: promoted/u);
});

test('every real-catalog state card has exactly one lifecycle label', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const cards = liveHtml.match(/<article[^>]+data-state-card="[^"]+"[\s\S]*?<\/article>/gu) ?? [];
  assert.ok(cards.length > 0);
  for (const card of cards) {
    assert.equal((card.match(/data-lifecycle="[^"]+"/gu) ?? []).length, 1, card.slice(0, 200));
  }
});

test('a scratch-catalog family with no lifecycle is labelled not recorded', () => {
  assertBuildPassed();
  const family = html.match(/<section[^>]+data-family="base\.grouped"[\s\S]*?<\/section>/u)?.[0] ?? '';
  assert.ok(family);
  const card = family.match(/<article[^>]+data-state-card="[^"]+"[\s\S]*?<\/article>/u)?.[0] ?? '';
  assert.match(card, /data-lifecycle="not-recorded"/u);
  assert.match(card, /Lifecycle: not recorded/u);
  assert.doesNotMatch(family, /incomplete record/u);
});

test('a mixed scratch family retains each token lifecycle on its own card', () => {
  const folder = path.join(workspace, 'mixed-lifecycle-catalog');
  const catalog = path.join(folder, 'token_catalog');
  const generated = path.join(folder, 'generated');
  const out = path.join(folder, 'dist');
  materializeFixtures(fixtureRoot, catalog);
  const tierFile = path.join(catalog, '00-foundations.tokens.json');
  const tier = JSON.parse(readFileSync(tierFile, 'utf8'));
  tier.base.grouped.scale.$extensions = { 'app.caelos': { states: ['default', 'hover'] } };
  tier.base.grouped.scale.compact.$extensions = { 'app.caelos': { lifecycle: 'promoted' } };
  tier.base.grouped.scale.roomy = {
    $type: 'dimension',
    $value: { value: 4, unit: 'px' },
    $extensions: { 'app.caelos': { lifecycle: 'proposed' } },
  };
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  const generation = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', catalog,
    '--templates', path.join(root, 'templates'),
    '--out', generated,
  ]);
  assert.equal(generation.status, 0, generation.stderr || generation.stdout);
  const build = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', generated,
    '--out', out,
  ], catalogOptions());
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const document = readFileSync(path.join(out, 'index.html'), 'utf8');
  const family = document.match(/<section[^>]+data-family="base\.grouped"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const cards = family.match(/<article[^>]+data-state-card="[^"]+"[\s\S]*?<\/article>/gu) ?? [];
  assert.equal(cards.length, 2);
  assert.match(family, /data-lifecycle="mixed"/u);
  for (const [index, card] of cards.entries()) {
    const lifecycle = ['promoted', 'proposed'][index];
    assert.match(card, new RegExp(`data-lifecycle="${lifecycle}"`, 'u'));
    assert.match(card, new RegExp(`Lifecycle: ${lifecycle}`, 'u'));
  }
});

test('a token lifecycle takes precedence over its enclosing record lifecycle', () => {
  const folder = path.join(workspace, 'family-lifecycle-catalog');
  const catalog = path.join(folder, 'token_catalog');
  const generated = path.join(folder, 'generated');
  const out = path.join(folder, 'dist');
  materializeFixtures(fixtureRoot, catalog);
  const tierFile = path.join(catalog, '00-foundations.tokens.json');
  const tier = JSON.parse(readFileSync(tierFile, 'utf8'));
  tier.base.grouped.scale.$extensions = {
    'app.caelos': { lifecycle: 'promoted', states: ['default', 'hover'] },
  };
  tier.base.grouped.scale.compact.$extensions = { 'app.caelos': { lifecycle: 'proposed' } };
  tier.base.grouped.scale.roomy = {
    $type: 'dimension',
    $value: { value: 4, unit: 'px' },
    $extensions: { 'app.caelos': { lifecycle: 'proposed' } },
  };
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  const generation = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', catalog,
    '--templates', path.join(root, 'templates'),
    '--out', generated,
  ]);
  assert.equal(generation.status, 0, generation.stderr || generation.stdout);
  const build = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', generated,
    '--out', out,
  ], catalogOptions());
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const document = readFileSync(path.join(out, 'index.html'), 'utf8');
  const family = document.match(/<section[^>]+data-family="base\.grouped"[\s\S]*?<\/section>/u)?.[0] ?? '';
  const cards = family.match(/<article[^>]+data-state-card="[^"]+"[\s\S]*?<\/article>/gu) ?? [];
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.match(card, /data-lifecycle="proposed"/u);
    assert.match(card, /Lifecycle: proposed/u);
  }
});

test('duplicate leaf keys resolve to their exact JSON paths', () => {
  assertBuildPassed();
  const space = html.match(/href="([^"]+#L16)"[^>]+data-token-path="base\.space\.repeat"/u)?.[1];
  const blur = html.match(/href="([^"]+#L33)"[^>]+data-token-path="base\.blur\.repeat"/u)?.[1];
  assert.ok(space, 'base.space.repeat should link to line 16');
  assert.ok(blur, 'base.blur.repeat should link to line 33');
});

test('every fixture token and card source line resolves to its full JSON path', () => {
  assertBuildPassed();
  const catalog = path.join(workspace, 'token_catalog');
  for (const link of sourceLinks(html)) {
    assert.match(link, new RegExp(`/blob/${catalogRevision}/token_catalog/`, 'u'));
  }
  for (const { link, tokenPath } of tokenSourceLinks(html)) {
    assert.deepEqual(assertLinkResolves(link, catalog), tokenPath.split('.'));
  }
  for (const { sourcePath, link } of cardSourceLinks(html)) {
    assert.deepEqual(assertLinkResolves(link, catalog), sourcePath.split('.'));
  }
});

test('the repository live catalog builds in temporary folders with resolved source lines', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  assert.equal(existsSync(path.join(root, 'live-generated')), false);
  const expected = readdirSync(path.join(root, 'token_catalog')).filter((file) => /^0[0-6]-.*\.tokens\.json$/u.test(file));
  const tiers = [...liveHtml.matchAll(/data-tier-file="([^"]+)"/gu)];
  assert.deepEqual(tiers.map(([, file]) => file).sort(), [...expected, 'recipes'].sort());
  const catalog = path.join(root, 'token_catalog');
  const links = sourceLinks(liveHtml);
  assert.ok(links.length > 0);
  for (const link of links) {
    assert.match(link, new RegExp(`/blob/${catalogRevision}/token_catalog/`, 'u'));
  }
  for (const { link, tokenPath } of tokenSourceLinks(liveHtml)) {
    assert.deepEqual(assertLinkResolves(link, catalog), tokenPath.split('.'));
  }
  for (const { sourcePath, link } of cardSourceLinks(liveHtml)) {
    if (link.includes('/assets/')) {
      assert.equal(sourcePath, 'primitives.shared.icon');
      assert.ok(link.includes(`/blob/${catalogRevision}/assets/`));
      assert.ok(existsSync(path.join(root, link.split(`/blob/${catalogRevision}/`)[1])));
    } else if (link.includes('/recipes/')) {
      assert.ok(link.endsWith(`/blob/${catalogRevision}/recipes/${sourcePath}.yaml`), link);
      assert.ok(existsSync(path.join(root, 'recipes', `${sourcePath}.yaml`)));
    } else assert.deepEqual(assertLinkResolves(link, catalog), sourcePath.split('.'));
  }
});

test('catalog tokens carry string DTCG types and omit missing types', () => {
  const folder = path.join(workspace, 'token-type-catalog');
  const catalog = path.join(folder, 'token_catalog');
  const generated = path.join(folder, 'generated');
  const out = path.join(folder, 'dist');
  materializeFixtures(fixtureRoot, catalog);
  const tierFile = path.join(catalog, '00-foundations.tokens.json');
  const tier = JSON.parse(readFileSync(tierFile, 'utf8'));
  tier.base.color.untyped = { $value: 'none' };
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  const generation = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', catalog,
    '--templates', path.join(root, 'templates'),
    '--out', generated,
  ]);
  assert.equal(generation.status, 0, generation.stderr || generation.stdout);
  const build = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', generated,
    '--out', out,
  ], catalogOptions());
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const bundle = readFileSync(path.join(out, 'app.js'), 'utf8');
  const tokens = new Map([...bundle.matchAll(/\{\s*(?:"path"|path):\s*"([^"]+)",(?<fields>[^{}]*)\}/gu)].map((match) => {
    const type = /(?:"type"|type):\s*"([^"]+)"/u.exec(match.groups.fields)?.[1];
    return [match[1], { type }];
  }));
  assert.ok(tokens.has('base.color.ink'));
  assert.equal(tokens.get('base.color.ink').type, 'color');
  assert.ok(tokens.has('base.color.untyped'));
  assert.equal(tokens.get('base.color.untyped').type, undefined);
});

test('a scratch catalog with a tabs entry builds the viewer without passing a tabs prop', () => {
  const folder = path.join(workspace, 'tabs-entry-build');
  const catalog = path.join(folder, 'token_catalog');
  const generated = path.join(folder, 'generated');
  const out = path.join(folder, 'dist');
  materializeFixtures(fixtureRoot, catalog);
  const tierFile = path.join(catalog, '03-overlays.tokens.json');
  const tier = JSON.parse(readFileSync(tierFile, 'utf8'));
  tier.controls ??= {};
  tier.controls.shared ??= {};
  tier.controls.shared.UsageTabs = {
    $extensions: {
      'app.caelos': {
        lifecycle: 'draft',
        recipeInStaging: true,
        kind: 'tabs',
        contents: ['Usage', 'Cost'],
        layerOrder: ['list', 'panel'],
        madeOf: ['controls.shared.Button'],
        variants: { variant: ['default'] },
        defaultVariants: { variant: 'default' },
        states: ['active', 'inactive'],
      },
    },
  };
  writeFileSync(tierFile, `${JSON.stringify(tier, null, 2)}\n`);
  const generation = run(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', catalog,
    '--templates', path.join(root, 'templates'),
    '--out', generated,
  ]);
  assert.equal(generation.status, 0, generation.stderr || generation.stdout);
  const build = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', generated,
    '--out', out,
  ], catalogOptions());
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const document = readFileSync(path.join(out, 'index.html'), 'utf8');
  const tabsSection = document.match(/<section[^>]+data-family="controls\.shared\.UsageTabs"[\s\S]*?<\/section>/u)?.[0] ?? '';
  assert.match(tabsSection, /data-entry="controls\.shared\.UsageTabs"/u);
  assert.doesNotMatch(tabsSection, /not generated:/u);
});

test('candidate mode emits exactly the skip line and writes nothing', () => {
  const out = path.join(workspace, 'candidate-direct-out');
  const generated = path.join(workspace, 'candidate-direct-generated');
  const candidate = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--candidate', workspace,
    '--base', 'HEAD',
    '--git-root', root,
    '--out', out,
    '--generated', generated,
  ]);
  assert.equal(candidate.status, 0, candidate.stderr);
  assert.equal(candidate.stdout, `${skipLine}\n`);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(generated), false);
});

test('a first commit (--base none) skips the viewer build out loud and writes nothing', () => {
  const out = path.join(workspace, 'first-commit-out');
  const generated = path.join(workspace, 'first-commit-generated');
  const result = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--base', 'none',
    '--out', out,
    '--generated', generated,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^build:viewer: skipped for a repository's first commit/u);
  assert.equal(existsSync(out), false);
  assert.equal(existsSync(generated), false);
});

test('the catalog candidate attack cannot evaluate planted generated code', () => {
  const candidate = unpackCandidate(workspace);
  const marker = path.join(workspace, 'candidate-code-ran');
  const planted = path.join(candidate, 'generated/components/index.ts');
  mkdirSync(path.dirname(planted), { recursive: true });
  writeFileSync(planted, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'executed');\nexport {};\n`);
  // With a changed builder, main leaves this file to the job unit, so the planted code reaches every later step.
  appendFileSync(path.join(candidate, 'atelier-engine/lib/card-css.mjs'), '// changed\n');
  const attack = run('npm', [
    'run', 'check:catalog', '--', '--candidate', candidate, ...baseArguments(workspace, candidate),
  ], catalogOptions());
  assert.equal(attack.status, 0, attack.stderr || attack.stdout);
  assert.equal(existsSync(marker), false);
  assert.equal(attack.stdout.split(skipLine).length - 1, 1, attack.stdout);
});

test('the browser bundle is a deferred classic script with hydratable server markup', () => {
  assertBuildPassed();
  assert.match(html, /<script defer src="\.\/app\.js"><\/script>/u);
  assert.doesNotMatch(html, /type="module"/u);
  assert.doesNotMatch(javascript, /^(?:import|export)\s/mu);
  assert.match(javascript, /^\(\(\) => \{/u);
  assert.match(html, /<!-- -->/u);
});

test('a missing GitHub remote fails loudly', () => {
  const repository = path.join(workspace, 'no-remote-repository');
  repositoryAt(repository, { remote: false });
  const missing = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', path.join(workspace, 'token_catalog'),
    '--generated', path.join(workspace, 'no-remote-generated'),
    '--out', path.join(workspace, 'no-remote-out'),
  ], { env: { CAELOS_CATALOG_GIT_ROOT: repository } });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot read a GitHub remote for source links; set remote\.origin\.url or pass --repository <https:\/\/github\.com\/owner\/repo>/u);
});

test('--repository supplies source links and the build repository HEAD', () => {
  const repository = path.join(workspace, 'explicit-repository');
  const head = repositoryAt(repository);
  const out = path.join(workspace, 'explicit-repository-out');
  const explicit = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', path.join(workspace, 'token_catalog'),
    '--generated', path.join(workspace, 'explicit-repository-generated'),
    '--out', out,
    '--repository', 'https://github.com/example/viewer',
  ], { env: { CAELOS_CATALOG_GIT_ROOT: repository } });
  assert.equal(explicit.status, 0, explicit.stderr || explicit.stdout);
  const document = readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.match(document, new RegExp(`https://github\\.com/example/viewer/blob/${head}/token_catalog/00-foundations\\.tokens\\.json#L`, 'u'));
  assert.doesNotMatch(document, /\/blob\/main\//u);
});

test('an empty catalog folder fails and names the folder', () => {
  const catalog = path.join(workspace, 'empty-catalog');
  mkdirSync(catalog);
  const empty = run(process.execPath, [
    path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog,
    '--generated', path.join(workspace, 'empty-generated'),
    '--out', path.join(workspace, 'empty-out'),
  ]);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, new RegExp(`catalog folder has no tier files: ${catalog.replaceAll('\\', '\\\\')}`, 'u'));
});

test('viewer runtime versions are exact and equal to the lockfile', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const dependency of ['esbuild', 'react', 'react-dom']) {
    assert.doesNotMatch(manifest.devDependencies[dependency], /^[~^]/u);
    assert.equal(manifest.devDependencies[dependency], lock.packages[`node_modules/${dependency}`].version);
  }
});


test('FC-1a (a) foundations group by the Figma manifest with one card per token', async () => {
  const { file, document } = liveDocuments.find(({ file }) => file === '00-foundations.tokens.json');
  const tokens = catalogTokens(document);
  const manifest = await readManifest('tier-0');
  const definitions = manifest.categories.flatMap((category) => category.families.map((family) => ({
    family,
    path: `base.${family.name.replaceAll(' / ', '.')}`,
  })));
  const rows = rowsIn(tierMarkup(file));
  assert.deepEqual(rows.map(({ path }) => path), definitions.map(({ path }) => path));
  for (const row of rows) {
    const definition = definitions.find(({ path }) => path === row.path);
    const members = tokens.filter((token) => definitions
      .filter(({ path: familyPath }) => token.path === familyPath || token.path.startsWith(`${familyPath}.`))
      .sort((left, right) => right.path.length - left.path.length)[0]?.path === row.path);
    assert.equal(row.cards.length, members.length);
    const numeric = ({ node }) => {
      const value = ['dimension', 'duration'].includes(node.$type) ? node.$value.value : node.$value;
      return (typeof value === 'number' || (typeof value === 'string' && value.trim())) ? Number(value) : NaN;
    };
    const figmaOrder = definition.family.lines.flatMap((line) => line.cards.map((card) => card.key));
    const ordered = figmaOrder.map((key) => members.find(({ path }) => path === key));
    const extras = members.filter(({ path }) => !figmaOrder.includes(path)).sort((left, right) => numeric(left) - numeric(right));
    for (const token of extras) {
      if (token.path === 'base.color.peach-gold-ink') {
        assert.equal(token.node.$extensions['app.caelos'].afterColor, 'base.color.peach-gold');
        const swatch = ordered.findIndex(({ path }) => path === 'base.color.peach-gold');
        assert.notEqual(swatch, -1);
        ordered.splice(swatch + 1, 0, token);
        continue;
      }
      const before = ordered.findIndex((candidate) => numeric(candidate) > numeric(token));
      ordered.splice(before < 0 ? ordered.length : before, 0, token);
    }
    assert.deepEqual(row.cards.map((card) => tokenSourceLinks(card)[0].tokenPath), ordered.map(({ path }) => path));
    for (const [index, card] of row.cards.entries()) {
      const token = ordered[index];
      const state = token.path.startsWith(`${row.path}.`) ? token.path.slice(row.path.length + 1) : token.path;
      assert.equal(/data-state-card="([^"]+)"/u.exec(card)[1], state);
      const title = token.node.$extensions['app.caelos'].displayName;
      if (token.node.$type === 'color' && title) assert.ok(card.includes(title), token.path);
    }
  }
});

test('FC-1a (b) semantic space has one row with one resolved alias card per token', () => {
  for (const { file, document } of liveDocuments.filter(({ file }) => file.startsWith('00-semantic.'))) {
    const rows = rowsIn(tierMarkup(file)).filter(({ path }) => path === 'sys.space');
    assert.equal(rows.length, 1, file);
    assert.equal(rows[0].cards.length, catalogTokens(document.sys.space).length);
    const tokens = catalogTokens(document.sys.space, ['sys', 'space']);
    assert.deepEqual(rows[0].cards.map((card) => tokenSourceLinks(card)[0].tokenPath), tokens.map(({ path }) => path));
    const index = new Map(liveDocuments.flatMap(({ document }) => catalogTokens(document)).map((token) => [token.path, token.node]));
    for (const [position, card] of rows[0].cards.entries()) {
      let alias = tokens[position].node.$value.slice(1, -1);
      while (/^\{[^{}]+\}$/u.test(index.get(alias).$value)) alias = index.get(alias).$value.slice(1, -1);
      assert.ok(card.replaceAll('<!-- -->', '').replaceAll('<wbr/>', '').includes(`→ ${alias}`), alias);
      assert.match(alias, /^base\./u);
    }
  }
});

test('FC-1a (c) token parameter specimens have exactly one preview and no generator message', () => {
  const cards = cardMarkup(liveHtml).filter((card) => card.includes('data-preview="specimen"') && !/data-specimen="(?:glyph|text-only)"/u.test(card));
  assert.ok(cards.length > 0);
  for (const card of cards) {
    assert.doesNotMatch(card, /not generated/iu);
    assert.equal((card.match(/data-specimen=/gu) ?? []).length, 1);
    assert.equal(tokenSourceLinks(card).length, 1);
  }
});

test('FC-1a (d) empty records appear once only in their category inventory', () => {
  const generated = generatedEntries();
  const empty = liveRecords().filter((record) => record.tokens.length === 0 && !generated.has(record.path));
  for (const record of empty) {
    const rows = rowsIn(tierMarkup(record.file));
    const manifest = figmaManifests.get(record.file);
    const definition = manifest?.categories.flatMap((category) => category.families)
      .find((family) => manifestCards(family).some((card) => card.path === record.path));
    assert.equal(rows.filter((row) => row.path === record.path).length, manifest && !definition ? 1 : 0, record.path);
    if (record.file === '01-primitives.tokens.json') assert.ok(definition, record.path);
    const inventory = rows.filter((row) => definition
      ? row.markup.includes(`data-figma-family="${definition.name}"`)
      : row.path === (manifest ? record.path : `${record.category}.open-inventory`));
    assert.equal(inventory.length, 1, record.path);
    const cards = inventory[0].cards.filter((card) => manifest
      ? card.includes(`data-source-path="${record.path}"`)
      : card.includes(`data-state-card="${record.name}"`));
    assert.equal(cards.length, 1, record.path);
    assert.match(cards[0], /data-preview="none"/u);
    const text = cards[0].replaceAll('<!-- -->', '').replaceAll('<wbr/>', '').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
    const extension = record.node.$extensions?.['app.caelos'];
    if (manifest) {
      // Figma mode shows only snapshot-visible inventory copy. The catalog remains
      // the source of lifecycle, slot, state and variant metadata.
      assert.match(cards[0], /data-figma-card=/u);
      if (record.node.$description) assert.ok(text.includes(record.node.$description), record.path);
      assert.equal(typeof (extension?.status ?? 'not recorded'), 'string', record.path);
      if (extension?.slots) assert.ok(extension.slots.every((slot) => typeof slot === 'string'), record.path);
      if (extension?.states) assert.ok(extension.states.every((state) => typeof state === 'string'), record.path);
      for (const values of Object.values(extension?.variants ?? {})) assert.ok(values.every((value) => typeof value === 'string'), record.path);
    } else {
      assert.ok(text.includes(`Status: ${extension?.status ?? 'not recorded'}`), record.path);
      if (record.node.$description) assert.ok(text.includes(record.node.$description), record.path);
      if (extension?.slots) assert.ok(text.includes(`Slots: ${extension.slots.join(', ')}`), record.path);
      if (extension?.states) assert.ok(text.includes(`States: ${extension.states.join(', ')}`), record.path);
      for (const [axis, values] of Object.entries(extension?.variants ?? {})) assert.ok(text.includes(`${axis}: ${values.join(', ')}`), record.path);
      assert.match(cards[0], /Not specified yet: the catalog holds no values for this entry|Component not generated:/u);
    }
  }
  for (const family of tierOneFamilies.filter((candidate) => manifestCards(candidate).some((card) => empty.some((record) => record.path === card.path)))) {
    const row = tierOneRow(family.name);
    const members = manifestCards(family).filter((card) => empty.some((record) => record.path === card.path));
    assert.deepEqual(row.cards.filter((card) => members.some((member) => card.includes(`data-source-path="${member.path}"`)))
      .map((card) => /data-source-path="([^"]+)"/u.exec(card)[1]), members.map(({ path: memberPath }) => memberPath));
  }
});

test('FC-1a (e) parameter families cover each record token exactly once', () => {
  const generated = generatedEntries();
  for (const record of liveRecords().filter((record) => record.tokens.length > 0 && !generated.has(record.path))) {
    const rows = rowsIn(tierMarkup(record.file)).filter((row) => !['Glyph / Default + Comfortable', 'Text-only actions', 'Status references']
      .some((name) => row.markup.includes(`data-figma-family="${name}"`)));
    const actual = rows.flatMap((row) => row.cards.flatMap((card) => tokenSourceLinks(card)
      .map(({ tokenPath }) => tokenPath).filter((tokenPath) => record.tokens.some(({ path: tokenPath_ }) => tokenPath_ === tokenPath))));
    assert.deepEqual([...actual].sort(), record.tokens.map(({ path }) => path).sort(), record.path);
    for (const token of record.tokens) {
      const definition = tierOneFamilies.find((family) => manifestCards(family).some((card) => card.path === token.path));
      const located = rows.filter((row) => row.cards.some((card) => tokenSourceLinks(card).some(({ tokenPath }) => tokenPath === token.path)));
      assert.equal(located.length, 1, token.path);
      if (definition) assert.ok(located[0].markup.includes(`data-figma-family="${definition.name}"`), token.path);
      const card = located[0].cards.find((candidate) => tokenSourceLinks(candidate).some(({ tokenPath }) => tokenPath === token.path));
      // A catalog-only card takes its family's Figma anatomy: it draws a specimen only where the
      // family's Figma cards have a specimen bed (or the whole family is catalog-only).
      const host = tierOneFamilies.find((family) => located[0].markup.includes(`data-figma-family="${family.name}"`));
      const hostDraws = !host || manifestCards(host).some((candidate) => candidate.blocks.specimen || candidate.blocks.pair
        || candidate.other?.some(({ name }) => name === 'Specimen'));
      if (definition ? card.includes('data-block="specimen"') : hostDraws) assert.match(card, /data-preview="specimen"/u);
      else {
        assert.match(card, /data-figma-card=/u, token.path);
        assert.match(card, /data-preview="none"/u);
      }
    }
  }
});

test('FC-1a (f) declared states equal unique card ids in every row', () => {
  for (const row of rowsIn(liveHtml).filter(({ markup }) => markup.includes('data-states='))) {
    const states = JSON.parse(/data-states="([^"]+)"/u.exec(row.markup)[1].replaceAll('&quot;', '"'));
    const actual = row.cards.map((card) => /data-state-card="([^"]+)"/u.exec(card)[1]);
    assert.deepEqual(states, actual, row.path);
    assert.equal(new Set(actual).size, actual.length, row.path);
  }
});

test('FC-1a (g) the Figma rows keep their declared states and show the written Button', () => {
  const record = liveRecords().find(({ path }) => path === 'controls.shared.button');
  const states = record.node.$extensions['app.caelos'].states;
  for (const variant of ['Primary', 'Tonal', 'Text']) {
    const rows = rowsIn(tierMarkup(record.file)).filter(({ markup }) => markup.includes(`data-figma-family="${variant} / Motion=Normal"`));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].cards.length, states.length);
    assert.deepEqual(rows[0].cards.map((card) => /data-state-card="[^"]*State=([^"&]+)/u.exec(card)[1].toLowerCase()), states);
    for (const card of rows[0].cards) {
      assert.match(card, /data-preview="live"/u);
      assert.match(card, new RegExp(`class="caelos-desktop-button" data-variant="${variant.toLowerCase()}"`, 'u'));
    }
  }
  assert.doesNotMatch(liveHtml, /class="caelos-controls-shared-button"/u, 'the older Button is on no page');
});

const builtRows = () => rowsIn(tierMarkup('recipes'));
const recipeCard = (id) => loadRecipes(path.join(root, 'recipes'), { catalog: loadCatalog(path.join(root, 'token_catalog')) }).cards.get(id);
const liveButton = (card) => /<button\b[^>]*class="caelos-desktop-button"[^>]*>/u.exec(card)?.[0];

test('the page of built components shows the written Button in every variant, size and state, and with each switch on', () => {
  const card = recipeCard('controls.shared.button');
  const variants = card.props.variant.enum;
  const sizes = card.props.size.enum;
  const states = Object.keys(card.fixed.states[variants[0]]);
  const rows = builtRows().filter(({ path: name }) => name.startsWith('desktop.controls.shared.button.'));
  const choices = variants.flatMap((variant) => sizes.map((size) => `${variant}.${size}`));
  assert.deepEqual(rows.map(({ path: name }) => name.slice('desktop.controls.shared.button.'.length)).sort(),
    [...choices, ...sizes.map((size) => `${size}.danger`), ...choices.map((choice) => `${choice}.isLabelHidden`)].sort());
  // A state that the app sets is a prop, and it reaches the element as the app's own would. The rest come from a mouse
  // or a keyboard, and only the viewer sets data-state.
  const marks = { default: '', disabled: ' disabled=""', success: ' data-success="true"' };
  for (const { path: name, cards } of rows) {
    assert.deepEqual(cards.map((markup) => /data-state-card="([^"]+)"/u.exec(markup)[1]), states, name);
    for (const [index, state] of states.entries()) {
      const button = liveButton(cards[index]);
      assert.ok(button, `${name} ${state} draws the written Button`);
      assert.ok(button.includes(marks[state] ?? ` data-state="${state}"`), `${name} ${state}: ${button}`);
      if (state === 'default') assert.doesNotMatch(button, / disabled=| data-success=| data-state=/u);
      assert.equal(button.includes(' data-danger="true"'), name.endsWith('.danger'), name);
      assert.equal(button.includes(' data-is-label-hidden="true"'), name.endsWith('.isLabelHidden'), name);
      const [, variant, size] = /data-variant="([^"]+)" data-size="([^"]+)"/u.exec(button);
      assert.ok(name.includes(`.${size}`) && (name.endsWith('.danger') || name.includes(`.${variant}.`)), `${name}: ${button}`);
    }
  }
});

for (const platform of ['desktop', 'mobile']) {
  test(`the page of built components shows every drawing of the written Icon, and names the ones it leaves out: ${platform}`, () => {
    const leftOut = liveGeneration.cards.written.find((item) => item.name === 'Icon' && item.platform === platform).glyphsLeftOut.map(({ glyph }) => glyph);
    const written = readFileSync(path.join(workspace, `live-generated/components/${platform}/Icon.tsx`), 'utf8');
    const drawings = [...written.matchAll(/^ {2}(\w+): \{ default: \[/gmu)].map((match) => match[1]);
    assert.ok(drawings.length > 0);
    const rows = builtRows().filter(({ path: name }) => name.startsWith(`${platform}.primitives.shared.icon.`));
    assert.deepEqual(rows.map(({ path: name }) => name.split('.').at(-1)).sort(), [...recipeCard('primitives.shared.icon').props.size.enum].sort());
    for (const { cards, markup } of rows) {
      assert.deepEqual(cards.map((card) => /data-state-card="([^"]+)"/u.exec(card)[1]).sort(), [...drawings].sort());
      for (const card of cards) assert.match(card, new RegExp(`<svg\\b[^>]*class="caelos-${platform}-icon"`, 'u'));
      for (const glyph of leftOut) assert.match(markup, new RegExp(`Has no (?:<!-- -->)?${glyph}\\b`, 'u'));
    }
  });
}

test('the page of built components draws a card with a behavior file in an empty app, and gives nothing extra to one without', () => {
  const hasFile = ({ card }) => existsSync(path.join(root, 'src/behavior', `${card}.ts`));
  const written = liveGeneration.cards.written;
  for (const name of ['AlertPermission', 'AlertQuestion']) assert.ok(written.some((item) => item.name === name && hasFile(item)), name);
  assert.ok(written.some((item) => !hasFile(item)));
  const page = cardMarkup(tierMarkup('recipes'));
  for (const item of written) {
    const card = recipeCard(item.card);
    const className = classOf(card, item.platform);
    const cards = page.filter((markup) => markup.includes(`class="${className}"`));
    assert.ok(cards.length > 0, item.name);
    for (const markup of cards) {
      assert.match(markup, /data-preview="live"/u, item.name);
      assert.doesNotMatch(markup, / behavior=/u, `${item.name}: the app's part is not an attribute of the page`);
      if (!hasFile(item)) continue;
      const { title, label, question, group, item: items, 'aria-label': name } = card.examples.default;
      const words = title ?? label ?? question?.[0].title ?? group?.[0].row[0].label ?? items?.[0].control['aria-label'] ?? name;
      assert.ok(markup.replaceAll('&#x27;', "'").replaceAll('&quot;', '"').includes(words), `${item.name} shows its example`);
    }
  }
});

test('in a browser, the cards with a behavior file work on the page of built components', async () => {
  const browser = await chrome();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await answerForGithub(page);
    await page.goto(`${pathToFileURL(path.join(workspace, 'live-dist/index.html')).href}#tier-recipes`);
    const permission = page.getByRole('dialog', { name: recipeCard('overlays.shared.alert-permission').examples.default.title }).first();
    const before = await page.getByRole('dialog').count();
    await permission.getByRole('button', { name: 'Clarify' }).click();
    await permission.getByRole('button', { name: 'Deny' }).click();
    assert.equal(await page.getByRole('dialog').count(), before - 1, 'the card that heard Deny closes, and no other');
    const [first, second] = recipeCard('overlays.shared.alert-question').examples.default.question.map(({ title }) => title);
    await page.getByRole('group', { name: first }).getByRole('button', { name: 'Next question' }).first().click();
    assert.ok(await page.getByRole('group', { name: second }).first().isVisible());
    // A menu lies over the page and stops it. Here it is a picture in its own place.
    const menu = page.locator('.live-component > [role=menu]').first();
    const [place, picture] = [await menu.locator('..').boundingBox(), await menu.boundingBox()];
    assert.ok(picture.height > 0 && picture.y >= place.y && picture.y + picture.height <= place.y + place.height);
    assert.equal(await page.locator('[inert]:not(.tier-panel)').count(), 0, 'it stops nothing of the page');
    assert.equal(await page.locator('#panel-tier-recipes[inert]').count(), 0, 'the open tab works');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test('a card with its own space, or too wide for its place, is laid out at 360px, and drawn as large as its place', async () => {
  const browser = await chrome();
  try {
    const page = await browser.newPage();
    await answerForGithub(page);
    await page.goto(`${pathToFileURL(path.join(workspace, 'live-dist/index.html')).href}#tier-recipes`);
    const measured = () => page.locator('.live-component > *').evaluateAll((cards) => cards
      .filter((card) => getComputedStyle(card).containerType !== 'normal' || card.parentElement.dataset.ownSpace === '')
      .map((card) => {
        const drawn = card.getBoundingClientRect();
        const place = card.parentElement.getBoundingClientRect();
        const edge = parseFloat(getComputedStyle(card.parentElement).padding);
        // Room below the card that is not the card's: the place has a least height, and the rows of a state card share what
        // is left over. Its title is empty, so the height of the title is that share.
        const least = parseFloat(getComputedStyle(card.parentElement).minHeight);
        const share = card.closest('.state-card').querySelector('.card-title').getBoundingClientRect().height;
        return {
          name: card.className, width: card.offsetWidth, height: card.offsetHeight,
          left: drawn.left - place.left - edge, right: place.right - edge - drawn.right,
          top: drawn.top - place.top - edge, bottom: place.height - share - Math.max(drawn.height + edge + edge, least),
          readout: card.closest('.state-card').querySelector('.card-heading span').textContent,
        };
      }));
    const check = (cards) => {
      for (const { name, width, height, left, right, top, bottom, readout } of cards) {
        assert.equal(width, 360, name);
        for (const [side, room] of Object.entries({ left, right, top, bottom })) assert.ok(Math.abs(room) < 0.1, `${name}, ${side}: ${room}px`);
        assert.equal(readout, `360 × ${height} px`, name);
      }
    };
    await page.waitForFunction(() => !document.body.innerText.includes('Measuring'));
    const before = await measured();
    for (const wide of ['alert-permission', 'alert-question', 'flow-nav']) assert.ok(before.some(({ name }) => name.includes(wide)), wide);
    check(before);
    // The next question has another height. Its place follows.
    const [{ title }] = recipeCard('overlays.shared.alert-question').examples.default.question;
    await page.getByRole('group', { name: title }).getByRole('button', { name: 'Next question' }).first().click();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const after = await measured();
    assert.notDeepEqual(after.map(({ height }) => height), before.map(({ height }) => height));
    check(after);
  } finally { await browser.close(); }
});

test('the page of built components gives the reason for each card and platform that is not built', () => {
  const list = JSON.parse(readFileSync(path.join(root, 'token_catalog/cards-not-built.json'), 'utf8'));
  const rows = builtRows();
  for (const { card, platform, reason } of list) {
    const row = rows.filter(({ path: name }) => name === `${platform}.${card}`);
    assert.equal(row.length, 1, `${card} on ${platform}`);
    assert.equal(row[0].cards.length, 0);
    assert.ok(row[0].markup.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").includes(`Component not generated: <!-- -->${reason}`), row[0].markup);
  }
  assert.ok(list.some(({ platform }) => platform === 'mobile'), 'the phone has a card that waits');
});

test('FC-1a (h) every card declares its preview kind', () => {
  const cards = cardMarkup(liveHtml);
  assert.ok(cards.length > 0);
  for (const card of cards) assert.match(card, /data-preview="(?:live|specimen|assembled|none)"/u);
});

const assembledFamilies = [
  'Surface finish',
  'Cloud states',
  'Interaction states',
];
function assembledRow(title) {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const names = tierOneFamilies.map((family) => family.name)
    .filter((name) => title === 'Surface finish' ? name.startsWith('Surface finish /') : name === title);
  const rows = names.map((name) => tierOneRow(name));
  return { cards: rows.flatMap(({ cards }) => cards), rows };
}

test('FC-1c (a) Surface finish enumerates recipe textures and reduced blocks', () => {
  const textures = Object.entries(materialRecipe.variants.texture).filter(([key]) => !['auto', 'cloud'].includes(key));
  const reduced = textures.filter(([, recipe]) => recipe['@media (prefers-reduced-transparency: reduce)']);
  const cards = assembledRow('Surface finish').cards.filter((card) => /data-figma-card="[^"]*Finish=/u.test(card));
  assert.equal(cards.length, textures.length + reduced.length);
  for (const [key] of textures) {
    const matching = cards.filter((card) => card.includes(`data-texture="${key}"`));
    assert.equal(matching.length, reduced.some(([name]) => name === key) ? 2 : 1, key);
    assert.equal(matching.filter((card) => card.includes('data-reduced=')).length, reduced.some(([name]) => name === key) ? 1 : 0, key);
  }
});

test('FC-1c (b) Cloud states has three cards and Interaction states has two', () => {
  for (const title of ['Cloud states', 'Interaction states']) {
    const expected = manifestCards(tierOneFamilies.find(({ name }) => name === title)).length;
    assert.equal(assembledRow(title).cards.length, expected, title);
  }
});

test('FC-1c (c) assembled families occupy their Figma-manifest positions', () => {
  const rendered = rowsIn(tierMarkup('01-primitives.tokens.json'))
    .map(({ markup }) => /data-figma-family="([^"]+)"/u.exec(markup)?.[1]).filter(Boolean);
  const expected = tierOneFamilies.filter((family) => family.kind !== 'artwork').map((family) => family.name);
  for (const title of assembledFamilies) {
    const names = expected.filter((name) => title === 'Surface finish' ? name.startsWith('Surface finish /') : name === title);
    assert.deepEqual(rendered.filter((name) => names.includes(name)), names, title);
  }
});

test('FC-1c (d) assembled cards name recipes and CSS reads without value tiles or generation warnings', () => {
  for (const title of assembledFamilies) for (const card of assembledRow(title).cards.filter((candidate) => candidate.includes('data-preview="assembled"'))) {
    const visible = card.replace(/<[^>]*>/gu, '').replaceAll('&quot;', '"');
    assert.doesNotMatch(visible, /\{"value"|not generated/iu);
    assert.doesNotMatch(card, /data-specimen="value"/u);
    assert.match(card, /data-recipe=/u);
    assert.match(card, /aria-label="Reads"/u);
    assert.equal(tokenSourceLinks(card).length, 0, title);
    assert.equal((card.match(/data-specimen=/gu) ?? []).length, 1);
  }
});

function assembledConstruction(card) {
  const element = /<div\b[^>]*data-specimen="(?:material|cloud|focus)"[^>]*>/u.exec(card)?.[0];
  assert.ok(element, 'assembled element exists');
  const attributes = new Map([...element.matchAll(/([\w-]+)="([^"]*)"/gu)].map(([, key, value]) => [key, value]));
  const classes = attributes.get('class').split(/\s+/u);
  const emitted = readFileSync(path.join(workspace, 'live-dist/app.css'), 'utf8');
  const declarations = [...emitted.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].flatMap(([, selectors, body]) => {
    const applies = selectors.trim().split(',').some((selector) => {
      const plain = selector.trim().replace(/::before$/u, '');
      const className = /^\.([\w-]+)/u.exec(plain)?.[1];
      if (!classes.includes(className)) return false;
      const conditions = [...plain.matchAll(/\[([\w-]+)(?:=(?:"([^"]*)"|([^\]\s]+)))?\]/gu)];
      if (!conditions.every(([, key, quoted, unquoted]) => attributes.has(key)
        && (quoted === undefined && unquoted === undefined || attributes.get(key) === (quoted ?? unquoted)))) return false;
      assert.equal(plain.replace(/^\.[\w-]+/u, '').replace(/\[[^\]]+\]/gu, ''), '', `unsupported specimen selector: ${selector}`);
      return true;
    });
    return applies ? [body] : [];
  }).join('\n');
  const reads = (value) => [...value.matchAll(/var\((--[\w-]+)/gu)].map(([, name]) => name);
  const entries = declarations.split(';').map((declaration) => {
    const colon = declaration.indexOf(':');
    return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1)];
  });
  const needed = new Set(reads(element));
  for (const [property, value] of entries) if (!property.startsWith('--')) reads(value).forEach((name) => needed.add(name));
  let previous;
  do {
    previous = needed.size;
    for (const [property, value] of entries) if (needed.has(property)) reads(value).forEach((name) => needed.add(name));
  } while (previous !== needed.size);
  const variables = [...new Set(entries.filter(([property]) => !property.startsWith('--') || needed.has(property))
    .flatMap(([, value]) => reads(value)).concat(reads(element)))];
  const list = /<ul[^>]*aria-label="Reads"[^>]*>([\s\S]*?)<\/ul>/u.exec(card)?.[1];
  assert.ok(list, 'assembled card has a Reads list');
  const listed = [...list.replaceAll('<wbr/>', '').matchAll(/<code>(--[\w-]+)<\/code>/gu)].map(([, name]) => name);
  return { variables, listed };
}

test('FC-1c.1 (a) every assembled Reads list equals its CSS references in first-appearance order', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const cards = cardMarkup(liveHtml).filter((card) => card.includes('data-preview="assembled"'));
  const nonTierOne = liveDocuments.filter(({ file }) => file !== '01-primitives.tokens.json')
    .reduce((count, { file }) => count + cardMarkup(tierMarkup(file)).filter((card) => card.includes('data-preview="assembled"')).length, 0);
  const tierOneExpected = tierOneFamilies.filter((family) => family.name === 'Interaction states'
    || family.name === 'Cloud states' || family.name.startsWith('Surface finish /'))
    .flatMap(manifestCards).filter((card) => !/Composer/u.test(card.key)).length;
  assert.equal(cards.length, nonTierOne + tierOneExpected, 'manifest-backed Surface, Cloud and Interaction cards');
  for (const card of cards) {
    const { variables, listed } = assembledConstruction(card);
    assert.ok(variables.some((name) => name.startsWith('--caelos-material-')));
    assert.deepEqual(listed, variables, /data-state-card="([^"]+)"/u.exec(card)[1]);
    assert.equal(tokenSourceLinks(card).length, 0);
    assert.doesNotMatch(card, /Computed:|Recipe paint:/u);
  }
});

test('FC-1c.1 (c) Glass reads blur and base-alpha without graph variables', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const cards = cardMarkup(liveHtml).filter((card) => card.includes('data-texture="glass"') && !card.includes('data-reduced='));
  assert.equal(cards.length, 3, 'primitives and both semantic themes');
  for (const card of cards) {
    const { listed } = assembledConstruction(card);
    assert.ok(listed.includes('--caelos-material-glass-blur'));
    assert.ok(listed.includes('--caelos-material-glass-base-alpha'));
    assert.ok(listed.every((variable) => !variable.startsWith('--caelos-material-graph-')));
  }
});

test('FC-1c.1 (d) Plain does not read glass blur', () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const cards = cardMarkup(liveHtml).filter((card) => card.includes('data-texture="plain"'));
  assert.equal(cards.length, 3, 'primitives and both semantic themes');
  for (const card of cards) {
    assert.ok(!assembledConstruction(card).listed.includes('--caelos-material-glass-blur'));
  }
});

test('FC-1c serializer preserves custom properties, nested selectors and conditional blocks', async () => {
  const { recipeCss } = await import('../viewer/recipe-css.mjs');
  const output = recipeCss('.sample', {
    backgroundColor: 'currentColor', '--sample-ink': 'currentColor',
    '&:hover, &:focus-visible': { color: 'inherit', '&::before': { opacity: 'var(--base-opacity-fraction-0-23)' } },
    '@media (prefers-reduced-transparency: reduce)': { backdropFilter: 'none' },
    '@supports not (backdrop-filter: none)': { backgroundImage: 'none' },
  });
  assert.match(output, /background-color:\s*currentColor;/u);
  assert.match(output, /--sample-ink:\s*currentColor;/u);
  assert.match(output, /\.sample:hover, \.sample:focus-visible\s*\{\s*color:\s*inherit;/u);
  assert.match(output, /:is\(\.sample:hover, \.sample:focus-visible\)::before\s*\{\s*opacity:/u);
  assert.match(output, /@media \(prefers-reduced-transparency: reduce\)\s*\{\s*\.sample\s*\{\s*backdrop-filter:\s*none;/u);
  assert.match(output, /@supports not \(backdrop-filter: none\)\s*\{\s*\.sample\s*\{\s*background-image:\s*none;/u);
});

async function kindFunction() {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { outputFiles } = await require('esbuild').build({
    entryPoints: [path.join(root, 'viewer/src/specimenKind.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  return (await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)).specimenKind;
}

function resolvedCatalogToken(token, index) {
  const seen = new Set();
  while (typeof token.node.$value === 'string' && /^\{[^{}]+\}$/u.test(token.node.$value)) {
    const target = token.node.$value.slice(1, -1);
    assert.ok(!seen.has(target), `cyclic alias: ${token.path} → ${target}`);
    seen.add(target);
    assert.ok(index.has(target), `unresolved alias: ${token.path} → ${target}`);
    token = index.get(target);
  }
  return token;
}

function liveSpecimens() {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  return liveDocuments.flatMap(({ file, document }) => {
    const index = new Map([...liveDocuments.flatMap((d) => catalogTokens(d.document)), ...catalogTokens(document)]
      .map((token) => [token.path, token]));
    const own = new Map(catalogTokens(document).map((token) => [token.path, token]));
    return rowsIn(tierMarkup(file)).flatMap((row) => row.cards.flatMap((card) => {
      if (!card.includes('data-preview="specimen"') || iconPresentationPaths.includes(row.path)) return [];
      const match = /data-specimen="([^"]+)" data-token-path="([^"]+)"/u.exec(card);
      if (!match) return [];
      const [, kind, tokenPath] = match;
      const token = own.get(tokenPath);
      if (!token) {
        assert.ok(index.has(tokenPath), tokenPath);
        const declared = figmaManifests.get(file)?.categories.flatMap((category) => category.families)
          .some((family) => manifestCards(family).some((entry) => entry.path === tokenPath));
        assert.ok(declared, `cross-tier specimen must be declared by this tier's Figma manifest: ${tokenPath}`);
        return [];
      }
      return [{ token, base: resolvedCatalogToken(token, index), family: row.path, kind, card, file }];
    }));
  });
}

test('FC-1d (a) live value tiles are limited to unresolved kinds, currently none', async () => {
  const kind = await kindFunction();
  const specimens = liveSpecimens();
  assert.ok(specimens.length > 0);
  const exceptions = specimens.filter(({ base }) => kind({ path: base.path, type: base.node.$type }) === 'value');
  assert.deepEqual(exceptions.map(({ token }) => token.path), [], 'current catalog has no base value kinds');
  const allowed = new Set(exceptions.map(({ token }) => token.path));
  assert.deepEqual(specimens.filter((specimen) => specimen.kind === 'value' && !allowed.has(specimen.token.path))
    .map(({ token }) => token.path), []);
});

test('FC-1d (b) all 25 unmatched aliases draw the kind of their resolved foundation', async () => {
  const kind = await kindFunction();
  const specimens = liveSpecimens();
  const foundations = new Map(specimens.filter(({ file }) => file === '00-foundations.tokens.json')
    .map((specimen) => [specimen.token.path, specimen]));
  const aliases = specimens.filter(({ token, base, family, file }) => !file.startsWith('00-') && token.path !== base.path
    && kind({ path: token.path, type: token.node.$type }, family) === 'value');
  // All 34 controls.shared.button tokens appear on the board, adding tint, rest-mix,
  // engaged-mix, lens-radius-x and lens-radius-y to the unmatched foundation aliases.
  assert.deepEqual(aliases.map(({ token }) => token.path).filter((key) => key.startsWith('overlays.shared.alert.')).sort(), [
    'overlays.shared.alert.kicker-line', 'overlays.shared.alert.title-line', 'overlays.shared.alert.wash-end',
  ]);
  assert.equal(aliases.length, 25);
  assert.deepEqual(aliases.map(({ token, base, kind: actual }) => {
    const foundation = foundations.get(base.path);
    assert.ok(foundation, base.path);
    assert.equal(foundation.kind, kind({ path: base.path, type: base.node.$type }), base.path);
    return { path: token.path, actual, expected: foundation.kind };
  }).filter(({ actual, expected }) => actual !== expected), []);
});

test('FC-1d own family and path rules precede the resolved kind, with value as the final fallback', async () => {
  const kind = await kindFunction();
  const base = { path: 'base.opacity.fraction', type: 'number' };
  assert.equal(kind({ path: 'primitives.shared.glass.falloff-strength', type: 'number' }, '', base), 'fraction');
  assert.equal(kind({ path: 'sample', type: 'number' }, 'scale', base), 'scale');
  assert.equal(kind({ path: 'sample', type: 'number' }, '', base), kind(base));
  assert.equal(kind({ path: 'sample', type: 'number' }, '', { path: 'base.unknown', type: 'number' }), 'value');
});

test('FC-1b kind rules honor specified words, types and precedence', async () => {
  const kind = await kindFunction();
  const cases = [
    ['color', 'space.blue', 'swatch'],
    ['dimension', 'space.radius', 'gap'], ['dimension', 'radius.edge', 'radius'],
    ['dimension', 'stroke.blur', 'border'], ['dimension', 'blur.optical', 'blur'],
    ['dimension', 'type.size.body', 'font-size'], ['dimension', 'initials-size', 'font-size'],
    ['dimension', 'type.line.body', 'line-height'], ['dimension', 'distance', 'distance'],
    ['dimension', 'width', 'size'], ['fontFamily', 'body', 'font-family'],
    ['fontWeight', 'body', 'font-weight'], ['duration', 'motion', 'duration'],
    ['cubicBezier', 'motion', 'easing'], ['number', 'alpha', 'opacity'],
    ['number', 'saturation', 'saturation'], ['number', 'degrees', 'angle'],
    ['number', 'falloff', 'fraction'], ['number', 'factor', 'scale'],
    ['number', 'stack', 'stack'], ['number', 'spring.mass', 'spring'],
    ['number', 'tracking', 'tracking'], ['number', 'word-spacing', 'word-spacing'],
    ['number', 'feature.zero', 'feature'], ['number', 'unclassified', 'value'],
    ['number', 'platform', 'value'], ['string', 'opacity', 'value'],
  ];
  for (const [type, path, expected] of cases) assert.equal(kind({ type, path }), expected, path);
  assert.equal(kind({ type: 'dimension', path: 'small' }, 'field-group'), 'gap');
  assert.equal(kind({ type: 'dimension', path: 'opticalSize' }), 'font-size');
});

test('FC-1b live specimens cover every token kind, variable and semantic alias without raw JSON', async () => {
  assert.equal(liveResult.status, 0, liveResult.stderr || liveResult.stdout);
  const kind = await kindFunction();
  const variables = new Set([...readFileSync(path.join(root, 'generated/tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+):/gmu)].map((m) => m[1]));
  for (const { file, document } of liveDocuments) {
    const index = new Map([...liveDocuments.flatMap((d) => catalogTokens(d.document)), ...catalogTokens(document)]
      .map((t) => [t.path, t.node]));
    for (const card of cardMarkup(tierMarkup(file))) {
      assert.doesNotMatch(card.replace(/<[^>]*>/gu, '').replaceAll('&quot;', '"'), /\{"value"/u);
      if (!card.includes('data-preview="specimen"') || /data-specimen="(?:glyph|text-only)"/u.test(card)) continue;
      const specimens = [...card.matchAll(/<[^>]+data-specimen="([^"]+)"[^>]*>/gu)];
      assert.equal(specimens.length, 1, card.slice(0, 200));
      const specimen = specimens[0];
      const tokenPath = /data-token-path="([^"]+)"/u.exec(specimen[0])?.[1];
      let node = index.get(tokenPath);
      let resolvedPath = tokenPath;
      while (typeof node?.$value === 'string' && /^\{.*\}$/u.test(node.$value)) {
        resolvedPath = node.$value.slice(1, -1);
        node = index.get(resolvedPath);
      }
      // Semantic cards use the base; other cards try their own path before the base.
      const semantic = file.includes('semantic');
      const home = liveDocuments.find(({ document: homeDocument }) => catalogTokens(homeDocument).some((token) => token.path === tokenPath));
      assert.ok(home, tokenPath);
      const source = catalogTokens(home.document).find((t) => t.path === tokenPath)?.node;
      const expected = kind({ path: semantic ? resolvedPath : tokenPath, type: semantic ? node?.$type : source?.$type },
        source?.$extensions?.['app.caelos']?.family, { path: resolvedPath, type: node?.$type });
      assert.equal(specimen[1], expected, tokenPath);
      const variable = /data-specimen-var="([^"]+)"/u.exec(specimen[0])?.[1];
      assert.ok(variable === 'catalog' || variables.has(variable), `${tokenPath}: ${variable}`);
      if (semantic) assert.match(variable, /^--base-/u, tokenPath);
    }
  }
});

const iconManifest = JSON.parse(readFileSync(path.join(root, 'assets/icons/manifest.json'), 'utf8')).sort((a, b) => a.galleryIndex - b.galleryIndex);
const iconRecord = JSON.parse(readFileSync(path.join(root, 'token_catalog/01-primitives.tokens.json'), 'utf8')).primitives.shared.icon;
const iconGlossary = iconRecord.$extensions['app.caelos'].glossary;
const iconGroups = Object.entries(iconGlossary).filter(([, entries]) => Array.isArray(entries) && entries.some((entry) => entry.glyph));
const glossaryExtras = [...new Map(iconGroups.flatMap(([, entries]) => entries).filter((entry) => entry.source && !iconManifest.some(({ glyph }) => glyph === entry.glyph)).map((entry) => [entry.glyph, entry])).values()];
const iconPresentationPaths = ['primitives.shared.icon.glyphs'];
function iconRow() {
  return tierOneRow('Glyph / Default + Comfortable');
}
function glyphName(card) {
  return /aria-label="([^"]+) · Default"/u.exec(card)?.[1];
}
// On a Figma board the glyph's catalog facts sit in the card's collapsed details.
function glyphNotes(card) {
  return card.match(/<aside data-block="glyph-notes">([\s\S]*?)<\/aside>/u)?.[1];
}
function profileNotes(card, profile) {
  return glyphNotes(card)?.match(new RegExp(`<div data-notes-profile="${profile}">([\\s\\S]*?)</div>`, 'u'))?.[1];
}
function profileFigure(card, profile) {
  return card.match(new RegExp(`<figure data-glyph-profile="${profile}">([\\s\\S]*?)</figure>`, 'u'))?.[1];
}
function readableCard(card) {
  return card.replaceAll('<!-- -->', '').replace(/<[^>]+>/gu, '').replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#x27;', "'");
}
test('FC-3b (a) glyph cards preserve imported order and place catalog additions beside siblings', () => {
  const expected = manifestCards(tierOneFamilies.find(({ name }) => name === 'Glyph / Default + Comfortable'))
    .map(({ key }) => {
      const original = key.replace(/^Glyph=/u, '');
      return glossaryExtras.find(({ replacesGlyph }) => replacesGlyph === original)?.glyph ?? original;
    });
  const catalogOrder = [...iconManifest, ...glossaryExtras.filter(({ replacesGlyph }) => !replacesGlyph)]
    .map(({ glyph }) => glossaryExtras.find(({ replacesGlyph }) => replacesGlyph === glyph)?.glyph ?? glyph);
  const additions = glossaryExtras.filter(({ glyph, profileSources }) => profileSources && !expected.includes(glyph)).map(({ glyph }) => glyph);
  const shown = iconRow().cards.map(glyphName);
  assert.deepEqual(shown.filter((glyph) => expected.includes(glyph)), expected);
  assert.deepEqual([...shown].sort(), [...expected, ...additions].sort());
  for (const glyph of additions) {
    const siblings = iconGroups.find(([, entries]) => entries.some((entry) => entry.glyph === glyph))[1];
    const index = siblings.findIndex((entry) => entry.glyph === glyph);
    if (index > 0) assert.equal(shown[shown.indexOf(glyph) - 1], siblings[index - 1].glyph, `${glyph}: directly follows its glossary sibling`);
    else assert.ok(shown.indexOf(glyph) > Math.max(...expected.map((name) => shown.indexOf(name))), `${glyph}: unanchored addition follows imported glyphs`);
  }
  assert.deepEqual(expected, catalogOrder.filter((glyph) => expected.includes(glyph)));
  const rendered = rowsIn(tierMarkup('01-primitives.tokens.json'))
    .filter(({ markup }) => markup.includes('data-figma-family='))
    .map(({ markup }) => /data-figma-family="([^"]+)"/u.exec(markup)[1]);
  const iconFamilies = tierOneManifest.categories.find(({ name }) => name === 'Icons').families.map(({ name }) => name);
  assert.deepEqual(rendered.filter((name) => iconFamilies.includes(name)), iconFamilies);
});
test('FC-3b (b) every glyph has both inline profile drawings, source links and icon tokens', () => {
  for (const card of iconRow().cards) {
    const glyph = glyphName(card);
    for (const profile of ['default', 'comfortable']) {
      assert.equal((card.match(new RegExp(`data-specimen="glyph" data-profile="${profile}"`, 'gu')) ?? []).length, 1, `${glyph} ${profile}`);
      assert.match(card, new RegExp(`data-specimen="glyph" data-profile="${profile}"[^>]*><svg`, 'u'));
      const entry = iconManifest.find((entry) => entry.glyph === glyph)?.[profile];
      if (entry) assert.ok(readableCard(profileNotes(card, profile) ?? '').includes(`Frame ${entry.frame.join(' × ')} px · Art ${entry.art.join(' × ')} px`), `${glyph} ${profile}`);
      const extra = glossaryExtras.find((entry) => entry.glyph === glyph);
      const source = entry ? `assets/icons/${profile}/${glyph}.svg` : extra.profileSources?.[profile] ?? extra.source;
      const artwork = readFileSync(path.join(root, source), 'utf8').trim();
      if (extra?.artworkBounds) {
        for (const drawing of artwork.matchAll(/<path\b[^>]*>/gu)) assert.ok(card.includes(drawing[0]), `${glyph} preserves its paths while fitting`);
      } else assert.ok(card.includes(artwork), `${glyph} original artwork`);
      assert.ok(card.includes(`/blob/${catalogRevision}/${source}`), source);
    }
    const expectedTokens = ['ink', 'size', 'stroke-weight.default', 'stroke-weight.comfortable', 'artwork-coverage'].map((suffix) => `primitives.shared.icon.${suffix}`);
    if (glyph === 'MainChat') expectedTokens.push('base.border.px-1', 'base.ratio.fraction-0-45');
    assert.deepEqual(tokenSourceLinks(card).map(({ tokenPath }) => tokenPath), expectedTokens);
  }
});
test('FC-3b (c) every glossary meaning and the harness status show in the glyph card details', () => {
  for (const card of iconRow().cards) {
    const glyph = glyphName(card);
    const notes = glyphNotes(card);
    assert.ok(notes, `${glyph} has glyph notes in its details`);
    for (const [group, entries] of iconGroups) for (const entry of entries.filter((entry) => entry.glyph === glyph)) {
      const label = group.replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase().replace(/^./u, (letter) => letter.toUpperCase());
      assert.ok(readableCard(notes).includes(`${label}: ${entry.action}${entry.meaning ? ` — ${entry.meaning}` : ''}`), `${glyph} ${group}`);
      if (group === 'harnesses') assert.ok(readableCard(notes).includes(iconGlossary.harnessStatus));
    }
  }
});
test('FC-3b (d) frame metrics and fitting notes show in the details, not in the Figma drawings', () => {
  for (const card of iconRow().cards) {
    const glyph = glyphName(card);
    const entry = iconManifest.find((entry) => entry.glyph === glyph);
    const notes = readableCard(glyphNotes(card) ?? '');
    assert.equal(notes.includes('Not in the Figma gallery'), !entry, glyph);
    assert.equal(notes.includes('Comfortable not fitted in Figma'), Boolean(entry?.comfortable.sourceNote), glyph);
    for (const profile of ['default', 'comfortable']) {
      const figure = readableCard(profileFigure(card, profile) ?? '');
      assert.ok(!/Frame \d|Not in the Figma gallery|Comfortable not fitted/u.test(figure), `${glyph} ${profile} drawing carries no notes`);
      if (!entry) continue;
      const text = readableCard(profileNotes(card, profile) ?? '');
      assert.ok(text.includes(`Frame ${entry[profile].frame.join(' × ')} px · Art ${entry[profile].art.join(' × ')} px`), `${glyph} ${profile} metrics`);
      if (entry[profile].strokeNote) assert.ok(text.includes(entry[profile].strokeNote), `${glyph} ${profile} stroke note`);
    }
  }
});
test('FC-3b (e) icon presentation families match the Figma manifest', () => {
  const expected = tierOneManifest.categories.find(({ name }) => name === 'Icons').families.map(({ name }) => name);
  const rendered = rowsIn(tierMarkup('01-primitives.tokens.json'))
    .filter(({ markup }) => markup.includes('data-figma-family='))
    .map(({ markup }) => /data-figma-family="([^"]+)"/u.exec(markup)[1])
    .filter((name) => expected.includes(name));
  assert.deepEqual(rendered, expected);
});
test('Main Chat uses the shared glyph list and Default / Comfortable card recipe', () => {
  const cards = iconRow().cards.filter((card) => glyphName(card) === 'MainChat');
  assert.equal(cards.length, 1);
  const card = cards[0];
  const entry = iconGlossary.conversation.find(({ glyph }) => glyph === 'MainChat');
  for (const [profile, source] of Object.entries(entry.profileSources)) {
    const figure = profileFigure(card, profile);
    assert.ok(figure?.includes(readFileSync(path.join(root, source), 'utf8').trim()));
    assert.ok(figure.includes(`<figcaption>${profile === 'default' ? 'Default' : 'Comfortable'}</figcaption>`));
    const size = profile === 'default' ? 'primitives-shared-icon-size' : 'base-space-px-24';
    assert.ok(figure.includes(`inline-size:var(--${size});block-size:var(--${size})`));
    assert.ok(card.includes(`/blob/${catalogRevision}/${source}`));
  }
  assert.ok(readableCard(card).includes(entry.meaning));
  assert.ok(readableCard(card).includes(entry.construction));
  assert.doesNotMatch(tierMarkup('01-primitives.tokens.json'), /Optical glyphs|data-glyph-profile="(?:large|small)"/u);
});
test('FC-3b (e2) text-only and status-reference families match the glossary', () => {
  const word = (family, card) => /data-figma-card="([^"]+)"/u.exec(card)[1].slice(`${family} / `.length);
  const textOnly = tierOneRow('Text-only actions');
  assert.deepEqual(textOnly.cards.map((card) => word('Text-only actions', card)), iconGlossary.textOnly);
  for (const card of textOnly.cards) assert.match(card, /data-specimen="text-only"/u);
  const references = tierOneRow('Status references');
  assert.deepEqual(references.cards.map((card) => word('Status references', card)), iconGlossary.statusReferences.map(({ component }) => component));
  for (const card of references.cards) {
    assert.match(card, /data-preview="none"/u);
    assert.ok(readableCard(card).includes(`Drawn by component ${word('Status references', card)}; not a glyph`));
  }
});
test('FC-3b (f) glyph cards are specimens without value tiles or generator messages', () => {
  for (const card of iconRow().cards) {
    assert.match(card, /data-preview="specimen"/u);
    assert.doesNotMatch(readableCard(card), /\{"value"|not generated/iu);
    assert.doesNotMatch(card, /data-specimen="value"/u);
  }
});

test('FC-3c derived profile rules show in the details of each derived glyph', () => {
  const rules = iconRecord.$extensions['app.caelos'].artworkSizing.derivedGlyphs;
  for (const [glyph, rule] of Object.entries(rules)) for (const profile of ['default', 'comfortable']) {
    assert.equal(iconManifest.find(entry => entry.glyph === glyph)[profile].derivedFrom, rule.from);
  }
  for (const card of iconRow().cards) {
    const glyph = glyphName(card);
    for (const profile of ['default', 'comfortable']) {
      assert.ok(profileFigure(card, profile), `${glyph} ${profile}`);
      const text = readableCard(profileNotes(card, profile) ?? '');
      const source = iconManifest.find(entry => entry.glyph === glyph)?.[profile].derivedFrom;
      if (source) assert.ok(text.includes(`Drawn from ${source}, turned ${rules[glyph].degrees}°`), `${glyph} ${profile}`);
      else assert.ok(!text.includes('Drawn from'), `${glyph} ${profile}`);
    }
  }
});
