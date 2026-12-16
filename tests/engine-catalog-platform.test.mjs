// One platform rule for every catalog value (CLS-177): a declared platform wins,
// an entry gives its platform to its values, an unstated role in the type size and
// line scales is desktop, and any other unstated value is shared. Classify, gap
// repair and its recount, and lint (which generation runs) all read this one rule.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PLATFORMS, PROFILE_SCALES, platformOf, serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { lint, trace } from '../atelier-engine/lib/openeasel-lint.mjs';
import { readTiers, tokenIndex } from '../scripts/gap-repair.mjs';

const checkout = fileURLToPath(new URL('..', import.meta.url));
const catalogFile = (name) => JSON.parse(readFileSync(new URL(`../token_catalog/${name}`, import.meta.url), 'utf8'));
const tierNames = readdirSync(new URL('../token_catalog/', import.meta.url))
  .filter((name) => /^0[0-6]-[\w.-]+\.tokens\.json$/u.test(name) && !name.includes('.light.')).sort();
const tiers = tierNames.map((name) => ({ name, root: catalogFile(name) }));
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

const tree = {
  base: {
    radius: { 'px-8': value(px(8)), 'px-44': value(px(44), 'mobile') },
    type: { size: { 'px-14': value(px(14)), 'px-16': value(px(16), 'mobile') } },
  },
  primitives: { shared: { typography: {
    size: { label: value('{base.type.size.px-14}'), 'mobile-label': value('{base.type.size.px-16}', 'mobile') },
    line: { body: value('{base.type.size.px-14}') },
  } } },
  overlays: { shared: { alert: {
    $extensions: { 'app.caelos': { platform: 'desktop' } },
    radius: value('{base.radius.px-8}'),
    sheet: value('{base.radius.px-44}', 'mobile'),
    bare: { $type: 'dimension', $value: '{base.radius.px-8}', platform: 'shared' },
  } } },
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

test('an unstated role in the type size or line scale is the desktop scale', () => {
  assert.equal(platformOf(tree, 'primitives.shared.typography.size.label'), 'desktop');
  assert.equal(platformOf(tree, 'primitives.shared.typography.line.body'), 'desktop');
});

test('any other unstated value is shared, also in a family that has declared members', () => {
  assert.equal(platformOf(tree, 'base.radius.px-8'), 'shared');
  assert.equal(platformOf(tree, 'base.type.size.px-14'), 'shared');
});

test('only a value resolves; a group or a missing path does not', () => {
  assert.equal(platformOf(tree, 'overlays.shared.alert'), undefined);
  assert.equal(platformOf(tree, 'base.radius.px-99'), undefined);
  assert.equal(platformOf(tree, 'base.radius.px-8.deeper'), undefined);
  assert.equal(platformOf([{ base: {} }, tree], 'base.radius.px-44'), 'mobile');
});

test('shared serves every platform; mobile and desktop serve only themselves', () => {
  for (const job of ['mobile', 'desktop', 'shared']) assert.equal(serves('shared', job), true);
  assert.equal(serves('mobile', 'mobile'), true);
  assert.equal(serves('desktop', 'mobile'), false);
  assert.equal(serves('mobile', 'desktop'), false);
});

test('every value in the real catalog resolves to mobile, desktop or shared', () => {
  let count = 0;
  for (const root of roots) {
    for (const path of valuePaths(root)) {
      assert.ok(PLATFORMS.includes(platformOf(roots, path)), path);
      count += 1;
    }
  }
  assert.ok(count > 600, `walked ${count} values`);
});

test('the real catalog: the alert entry gives desktop to its unstated values; other unstated values are shared', () => {
  assert.equal(platformOf(roots, 'overlays.shared.alert.radius'), 'desktop');
  assert.equal(platformOf(roots, 'overlays.shared.alert.icon-size'), 'desktop');
  assert.equal(platformOf(roots, 'primitives.shared.typography.size.label'), 'desktop');
  assert.equal(platformOf(roots, 'primitives.shared.typography.size.mobile-label'), 'mobile');
  for (const path of ['sys.color.text-primary', 'base.color.text-primary', 'base.radius.md', 'base.type.line.px-24']) {
    assert.equal(platformOf(roots, path), 'shared', path);
  }
});

test('each profile scale holds declared mobile values beside unstated desktop roles', () => {
  for (const scale of PROFILE_SCALES) {
    const segments = scale.split('.');
    const family = roots.map((root) => segments.reduce((node, key) => node?.[key], root)).find(Boolean);
    assert.ok(family, scale);
    const declared = Object.values(family).map((node) => node?.$extensions?.['app.caelos']?.platform);
    assert.ok(declared.includes('mobile'), `${scale} holds a declared mobile value`);
    assert.ok(declared.includes(undefined), `${scale} holds an unstated role`);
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

test('lint, and so generation, never reports an unstated catalog value as unknown-platform', () => {
  const catalog = Object.assign({}, ...['00-foundations', '00-semantic.dark', '01-primitives', '02-controls']
    .map((name) => catalogFile(`${name}.tokens.json`)));
  const selector = '.caelos-controls-shared-button[data-variant="tonal"][data-state="default"]';
  const binding = {
    component: 'controls.shared.button', layout: 'answerLayout', variant: 'tonal', state: 'default',
    part: 'root', field: 'foreground', selector, property: 'color', pointer: '/layers/root/foreground',
  };
  for (const platform of ['mobile', 'desktop']) {
    const report = lint({
      type: 'ir', artifact: { layers: { root: { foreground: '{primitives.shared.typography.tone.default}' } } },
      catalog, platform, bindings: [binding],
    });
    assert.ok(!report.missingChecks.includes('unknown-platform'), `${platform}: ${report.missingChecks}`);
    assert.deepEqual(report.findings.filter(({ rule }) => rule === 'unknown-platform'), []);
  }
});
