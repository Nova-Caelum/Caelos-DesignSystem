// One platform rule for every catalog value (CLS-177; AGENTS.md, Daniel, PR #156): a
// value's platform is known only from a declaration on the value or on an entry above
// it, the nearest winning. Anything else is unknown, never shared and never guessed, and
// every step that needs a platform refuses it and names the declaration to add. Classify,
// gap repair and its recount, and lint (which generation runs) all read this one rule.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PLATFORMS, declarationFor, platformOf, serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { lint, trace } from '../atelier-engine/lib/openeasel-lint.mjs';
import { readTiers, tokenIndex } from '../scripts/gap-repair.mjs';

const checkout = fileURLToPath(new URL('..', import.meta.url));
const catalogFile = (name) => JSON.parse(readFileSync(new URL(`../token_catalog/${name}`, import.meta.url), 'utf8'));
const allNames = readdirSync(new URL('../token_catalog/', import.meta.url))
  .filter((name) => /^0[0-6]-[\w.-]+\.tokens\.json$/u.test(name)).sort();
const tiers = allNames.filter((name) => !name.includes('.light.')).map((name) => ({ name, root: catalogFile(name) }));
const roots = tiers.map(({ root }) => root);

const value = ($value, platform) => ({
  $type: 'dimension', $value, ...(platform ? { $extensions: { 'app.caelos': { platform } } } : {}),
});
const px = (n) => ({ value: n, unit: 'px' });

function valuePaths(node, segments = [], out = []) {
  if (Object.hasOwn(node, '$value')) out.push(segments.join('.'));
  else for (const [key, child] of Object.entries(node)) {
    if (!key.startsWith('$') && child && typeof child === 'object') valuePaths(child, [...segments, key], out);
  }
  return out;
}

function declarations(node, segments = [], out = []) {
  if (!node || typeof node !== 'object') return out;
  const info = node.$extensions?.['app.caelos'];
  if (info && Object.hasOwn(info, 'platform')) out.push([segments.join('.'), info.platform]);
  if (Object.hasOwn(node, '$value') && Object.hasOwn(node, 'platform')) out.push([segments.join('.'), node.platform]);
  for (const [key, child] of Object.entries(node)) if (!key.startsWith('$')) declarations(child, [...segments, key], out);
  return out;
}

const tree = {
  base: {
    radius: { 'px-8': value(px(8)), 'px-44': value(px(44), 'mobile') },
    type: { size: { 'px-14': value(px(14)), 'px-16': value(px(16), 'mobile') } },
  },
  primitives: { shared: { typography: {
    size: { label: value('{base.type.size.px-14}'), 'mobile-label': value('{base.type.size.px-16}', 'mobile') },
    line: { body: value('{base.type.size.px-14}') },
  } } },
  overlays: {
    shared: { alert: {
      $extensions: { 'app.caelos': { platform: 'desktop' } },
      radius: value('{base.radius.px-8}'),
      sheet: value('{base.radius.px-44}', 'mobile'),
      bare: { $type: 'dimension', $value: '{base.radius.px-8}', platform: 'shared' },
    }, card: { radius: value('{base.radius.px-8}') } },
    mobile: { card: { radius: value('{base.radius.px-8}') } },
  },
};

test('a platform declared on the value wins, even inside an entry declared for another platform', () => {
  assert.equal(platformOf(tree, 'base.radius.px-44'), 'mobile');
  assert.equal(platformOf(tree, 'overlays.shared.alert.sheet'), 'mobile');
  assert.equal(platformOf(tree, 'overlays.shared.alert.bare'), 'shared');
  assert.equal(platformOf(tree, 'primitives.shared.typography.size.mobile-label'), 'mobile');
});

test('a value with no declaration takes the platform of its nearest declaring entry', () => {
  assert.equal(platformOf(tree, 'overlays.shared.alert.radius'), 'desktop');
  assert.equal(platformOf(tree, ['overlays', 'shared', 'alert', 'radius']), 'desktop');
});

test('a value with no declaration on it or above it is unknown, also in a family with declared members', () => {
  assert.equal(platformOf(tree, 'base.radius.px-8'), null);
  assert.equal(platformOf(tree, 'base.type.size.px-14'), null);
  assert.equal(platformOf(tree, 'primitives.shared.typography.size.label'), null);
  assert.equal(platformOf(tree, 'primitives.shared.typography.line.body'), null);
});

test('a path segment names a product area, never a platform', () => {
  assert.equal(platformOf(tree, 'overlays.shared.card.radius'), null);
  assert.equal(platformOf(tree, 'overlays.mobile.card.radius'), null);
});

test('only a value resolves; a group or a missing path does not', () => {
  assert.equal(platformOf(tree, 'overlays.shared.alert'), undefined);
  assert.equal(platformOf(tree, 'base.radius.px-99'), undefined);
  assert.equal(platformOf(tree, 'base.radius.px-8.deeper'), undefined);
  assert.equal(platformOf([{ base: {} }, tree], 'base.radius.px-44'), 'mobile');
});

test('shared serves every platform; mobile and desktop serve only themselves; unknown serves none', () => {
  for (const job of PLATFORMS) {
    assert.equal(serves('shared', job), true);
    assert.equal(serves(null, job), false);
    assert.equal(serves(undefined, job), false);
    assert.equal(serves('tablet', job), false);
  }
  assert.equal(serves('mobile', 'mobile'), true);
  assert.equal(serves('desktop', 'mobile'), false);
  assert.equal(serves('mobile', 'desktop'), false);
});

test('the refusal for an unknown value names the declaration to add', () => {
  assert.match(declarationFor('base.radius.px-8'),
    /base\.radius\.px-8 has no platform: declare "platform" \(mobile, desktop or shared\) in its \$extensions\["app\.caelos"\] or on an entry above it/u);
});

test('every platform declaration in the real catalog, at any level, is mobile, desktop or shared', () => {
  const found = allNames.flatMap((name) => declarations(catalogFile(name)).map(([path, platform]) => [name, path, platform]));
  assert.ok(found.length > 0);
  for (const [name, path, platform] of found) assert.ok(PLATFORMS.includes(platform), `${name} ${path}: ${platform}`);
});

test('the light theme declares the same platform as the dark theme on every shared path', () => {
  const light = new Map(declarations(catalogFile('00-semantic.light.tokens.json')));
  const dark = new Map(declarations(catalogFile('00-semantic.dark.tokens.json')));
  for (const path of valuePaths(catalogFile('00-semantic.light.tokens.json'))) {
    const lightRoot = catalogFile('00-semantic.light.tokens.json');
    const darkRoot = catalogFile('00-semantic.dark.tokens.json');
    assert.equal(platformOf(lightRoot, path), platformOf(darkRoot, path), path);
  }
  assert.ok(light.size > 0 && dark.size > 0);
});

test('the real catalog: declared values and entries resolve; nothing else does', () => {
  let declared = 0;
  for (const root of roots) {
    for (const path of valuePaths(root)) {
      const platform = platformOf(roots, path);
      assert.ok(platform === null || PLATFORMS.includes(platform), path);
      if (platform) declared += 1;
    }
  }
  assert.ok(declared > 200, `declared ${declared}`);
  assert.equal(platformOf(roots, 'overlays.shared.alert.radius'), 'desktop');
  assert.equal(platformOf(roots, 'primitives.shared.typography.size.mobile-label'), 'mobile');
  assert.equal(platformOf(roots, 'primitives.shared.typography.size.label'), 'desktop');
  assert.equal(platformOf(roots, 'base.space.px-12'), 'shared');
});

test('every value in the type size and line scales declares mobile or desktop', () => {
  for (const scale of ['primitives.shared.typography.size', 'primitives.shared.typography.line']) {
    for (const path of valuePaths(scale.split('.').reduce((node, key) => node[key], catalogFile('01-primitives.tokens.json')))) {
      const platform = platformOf(roots, `${scale}.${path}`);
      assert.ok(['mobile', 'desktop'].includes(platform), `${scale}.${path}: ${platform}`);
    }
  }
});

test('gap repair and lint read the same platform as the rule for every real value', () => {
  const gapTokens = tokenIndex(readTiers(checkout));
  const tierRoots = roots.filter((_, at) => /^0[0-5]-/u.test(tiers[at].name));
  for (const [path, token] of gapTokens) {
    assert.equal(token.platform, platformOf(tierRoots, path), `gap repair ${path}`);
  }
  for (const root of roots) {
    for (const path of valuePaths(root)) {
      assert.equal(trace(root, `{${path}}`).chain[0].platform, platformOf(root, path), `lint ${path}`);
    }
  }
});

test('lint, and so generation, refuses an undeclared dependency as unknown-platform, whatever its path says', () => {
  const catalog = {
    base: { radius: { 'px-8': { ...value(px(8), 'shared'), $extensions: { 'app.caelos': { platform: 'shared', status: 'canon' } } } } },
    overlays: {
      shared: { card: { radius: { $type: 'dimension', $value: '{base.radius.px-8}', $extensions: { 'app.caelos': { status: 'canon' } } } } },
      mobile: { card: { radius: { $type: 'dimension', $value: '{base.radius.px-8}', $extensions: { 'app.caelos': { status: 'canon' } } } } },
    },
  };
  for (const area of ['shared', 'mobile']) {
    const reference = `{overlays.${area}.card.radius}`;
    assert.equal(trace(catalog, reference).chain[0].platform, null);
    assert.equal(Object.hasOwn(trace(catalog, reference).chain[0], 'namespace'), false);
    const report = lint({
      type: 'source-css', artifact: `.card{border-radius:var(--overlays-${area}-card-radius)}`, catalog, platform: 'mobile',
      bindings: [{ selector: '.card', property: 'border-radius', part: 'n1', state: 'default' }],
    });
    const unknown = report.findings.filter(({ rule }) => rule === 'unknown-platform');
    assert.deepEqual(unknown.map(({ subject }) => subject), [reference], `${area}: ${JSON.stringify(report.findings.map(f => f.rule))}`);
    assert.match(unknown[0].remedy, /declare "platform"/u);
  }
});
