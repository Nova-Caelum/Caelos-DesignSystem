import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(root, 'tests/fixtures/viewer');
const tierFiles = readdirSync(fixtures).filter((file) => file.endsWith('.fixture.json'))
  .map((file) => file.replace('.fixture.json', '.tokens.json')).sort();
const tierIds = tierFiles.map((file) => `tier-${file.replace(/[^a-z0-9]+/giu, '-')}`);
let workspace;
let elements;
let css;

// A stack preserves ancestry in the static markup, including nested articles.
function parseElements(html) {
  const stack = [];
  const result = [];
  const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
  for (const match of html.matchAll(/<(\/)?([a-z][\w-]*)\b([^>]*)>/giu)) {
    const [, closing, tag, source] = match;
    if (closing) {
      assert.equal(stack.pop()?.tag, tag, `unbalanced ${tag}`);
      continue;
    }
    const attrs = Object.fromEntries([...source.matchAll(/([^\s=\/]+)(?:="([^"]*)")?/gu)]
      .map(([, key, value]) => [key, value ?? '']));
    const text = html.slice(match.index + match[0].length).split('<')[0];
    const element = { tag, attrs, text, ancestors: [...stack] };
    result.push(element);
    if (!voidTags.has(tag) && !source.endsWith('/')) stack.push(element);
  }
  assert.equal(stack.length, 0);
  return result;
}

const hasClass = (element, name) => (element.attrs.class ?? '').split(/\s/u).includes(name);
const withAttribute = (name) => elements.filter((element) => Object.hasOwn(element.attrs, name));
const withRole = (role) => elements.filter((element) => element.attrs.role === role);

before(() => {
  workspace = mkdtempSync(path.join(tmpdir(), 'viewer-canvas-test-'));
  const catalog = path.join(workspace, 'catalog');
  const repository = path.join(workspace, 'repository');
  mkdirSync(catalog);
  mkdirSync(repository);
  for (const file of tierFiles) copyFileSync(path.join(fixtures, file.replace('.tokens.json', '.fixture.json')), path.join(catalog, file));
  const environment = { ...process.env, CAELOS_CATALOG_GIT_ROOT: repository };
  delete environment.NODE_TEST_CONTEXT;
  const run = (command, args, cwd = root) => {
    const result = spawnSync(command, args, { cwd, env: environment, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  };
  // Like viewer.test.mjs, give snapshot builds an independent source-link revision.
  run('git', ['init', '-q'], repository);
  run('git', ['config', 'user.name', 'Viewer Test'], repository);
  run('git', ['config', 'user.email', 'viewer@example.test'], repository);
  writeFileSync(path.join(repository, 'README.md'), 'viewer test repository\n');
  run('git', ['add', 'README.md'], repository);
  run('git', ['commit', '-qm', 'fixture'], repository);
  run(process.execPath, [path.join(root, 'viewer/build.mjs'),
    '--catalog', catalog, '--generated', path.join(workspace, 'generated'),
    '--out', path.join(workspace, 'dist'), '--repository', 'https://github.com/example/catalog']);
  elements = parseElements(readFileSync(path.join(workspace, 'dist/index.html'), 'utf8'));
  css = readFileSync(path.join(workspace, 'dist/app.css'), 'utf8');
});

after(() => { if (workspace) rmSync(workspace, { recursive: true, force: true }); });

test('(a) each tier article and all its families/cards belong to one SSR-visible canvas node', () => {
  const boards = elements.filter((element) => hasClass(element, 'react-flow'));
  const nodes = elements.filter((element) => hasClass(element, 'react-flow__node'));
  const articles = withAttribute('data-tier-file');
  assert.equal(boards.length, tierFiles.length);
  assert.equal(nodes.length, tierFiles.length);
  assert.deepEqual(articles.map((article) => article.attrs['data-tier-file']), tierFiles);
  for (const [index, article] of articles.entries()) {
    assert.ok(article.ancestors.includes(nodes[index]));
    assert.ok(nodes[index].ancestors.includes(boards[index]));
    assert.doesNotMatch(nodes[index].attrs.style ?? '', /visibility:\s*hidden/u);
  }
  for (const element of [...withAttribute('data-family'), ...withAttribute('data-state-card')]) {
    assert.equal(element.ancestors.filter((ancestor) => Object.hasOwn(ancestor.attrs, 'data-tier-file')).length, 1);
  }
});

test('(b) tier tabs link to hashes with the first selected in server markup', () => {
  const lists = withRole('tablist');
  const tabs = withRole('tab');
  assert.equal(lists.length, 1);
  assert.equal(tabs.length, tierFiles.length);
  for (const [index, tab] of tabs.entries()) {
    assert.ok(tab.ancestors.includes(lists[0]));
    assert.equal(tab.attrs.href, `#${tierIds[index]}`);
    assert.equal(tab.attrs['aria-selected'], String(index === 0));
  }
});

test('(c) only the first panel is active; the others are inactive and inert', () => {
  const panels = withRole('tabpanel');
  assert.equal(panels.length, tierFiles.length);
  for (const [index, panel] of panels.entries()) {
    assert.equal(Object.hasOwn(panel.attrs, 'data-inactive'), index !== 0);
    assert.equal(Object.hasOwn(panel.attrs, 'inert'), index !== 0);
  }
});

test('(d) no tier hash targets an element for native fragment scrolling', () => {
  for (const element of withAttribute('id')) assert.ok(!tierIds.includes(element.attrs.id), element.attrs.id);
});

test('(e) grouped fixtures retain every token, inventory record, and live state', () => {
  const entries = (node) => Object.entries(node).filter(([key]) => !key.startsWith('$'));
  function tokensIn(node, segments) {
    if (Object.hasOwn(node, '$value')) return [{ path: segments.join('.'), family: node.$extensions?.['app.caelos']?.family }];
    return entries(node).flatMap(([key, value]) => tokensIn(value, [...segments, key]));
  }
  for (const file of tierFiles) {
    const document = JSON.parse(readFileSync(path.join(fixtures, file.replace('.tokens.json', '.fixture.json')), 'utf8'));
    const families = new Set();
    const sources = [];
    for (const [rootName, rootNode] of entries(document)) {
      for (const [category, categoryNode] of entries(rootNode)) {
        const categoryPath = `${rootName}.${category}`;
        if (file.startsWith('00-')) {
          for (const token of tokensIn(categoryNode, [rootName, category])) {
            families.add(token.family ?? categoryPath);
            sources.push(token.path);
          }
          continue;
        }
        for (const [name, record] of entries(categoryNode)) {
          const recordPath = `${categoryPath}.${name}`;
          const tokens = tokensIn(record, [rootName, category, name]);
          if (recordPath === 'controls.shared.Button') {
            families.add(recordPath);
            sources.push(...record.$extensions['app.caelos'].states.map(() => recordPath));
          } else if (tokens.length) {
            for (const token of tokens) {
              families.add(token.path === recordPath ? recordPath : token.path.split('.').slice(0, -1).join('.'));
              sources.push(token.path);
            }
          } else {
            families.add(`${categoryPath}.open-inventory`);
            sources.push(recordPath);
          }
        }
      }
    }
    const belongs = (element) => element.ancestors.some((ancestor) => ancestor.attrs['data-tier-file'] === file);
    assert.deepEqual(withAttribute('data-family').filter(belongs).map((element) => element.attrs['data-family']).sort(), [...families].sort());
    assert.equal(withAttribute('data-state-card').filter(belongs).length, sources.length);
    assert.deepEqual(withAttribute('data-source-path').filter(belongs).map((element) => element.attrs['data-source-path']).sort(), sources.sort());
  }
});

test('(f) bundled CSS keeps inactive nodes hidden and frames at their token-only fixed width', () => {
  assert.match(css, /\[data-inactive\]\s+\.react-flow__node\s*,\s*\[data-inactive\]\s+\.react-flow__edge\s*\{\s*visibility:\s*hidden\s*!important;/u);
  assert.match(css, /\[data-inactive\]\s*,\s*\[data-inactive\]\s+\*\s*\{\s*pointer-events:\s*none\s*!important;/u);
  const rule = [...css.matchAll(/\.category-section\s*\{([^}]*)\}/gu)].map((match) => match[1]).join('\n');
  const width = rule.match(/(?:^|[;\s])width:\s*(calc\([^;]+\));/u)?.[1] ?? '';
  assert.match(width, /^calc\(/u);
  const terms = width.slice(5, -1).trim().split(/\s*\+\s*/u);
  assert.deepEqual(terms.sort(), [
    'var(--base-size-px-240)', 'var(--sys-space-grid-gap)',
    ...Array(5).fill('var(--sys-space-grid-column-min)'),
    ...Array(9).fill('var(--base-space-px-20)'),
    ...Array(2).fill('var(--sys-space-inset-default)'),
    ...Array(2).fill('var(--primitives-shared-foundation-separator-thickness)'),
  ].sort());
  assert.match(css, /\.react-flow__viewport/u);
  assert.match(css, /\.caelos-canvas\b/u);
  assert.match(css, /--base-size-px-240\s*:/u);
});

test('(g) inactive panels stay in layout without hidden attributes or display:none', () => {
  const inactive = withAttribute('data-inactive');
  assert.equal(inactive.length, tierFiles.length - 1);
  for (const panel of inactive) {
    assert.equal(Object.hasOwn(panel.attrs, 'hidden'), false);
    assert.doesNotMatch(panel.attrs.style ?? '', /display:\s*none/u);
  }
  const viewerCss = readFileSync(path.join(root, 'viewer/src/viewer.css'), 'utf8');
  assert.doesNotMatch(viewerCss, /display:\s*none/u);
  assert.match(viewerCss, /\[data-inactive\]\s*\{\s*visibility:\s*hidden/u);
});

test('(h) category frames have unique tier-prefixed slug ids and no duplicate marker', () => {
  const sections = elements.filter((element) => hasClass(element, 'category-section'));
  assert.ok(sections.length > tierFiles.length);
  assert.equal(withAttribute('data-category').length, 0);
  const ids = withAttribute('id').map((element) => element.attrs.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const section of sections) {
    const article = section.ancestors.find((element) => element.attrs['data-tier-file']);
    const tierId = tierIds[tierFiles.indexOf(article.attrs['data-tier-file'])];
    const title = elements.find((element) => hasClass(element, 'category-title') && element.ancestors.includes(section));
    assert.equal(section.attrs.id, `${tierId}--${title.text.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`);
    assert.equal(withAttribute('id').filter((element) => element.attrs.id === section.attrs.id).length, 1);
  }
});

test('(i) Contents links every category exactly once under one heading per tier', () => {
  const panels = elements.filter((element) => element.tag === 'nav' && element.attrs['aria-label'] === 'Contents');
  assert.equal(panels.length, 1);
  const panel = panels[0];
  assert.ok(panel.ancestors.some((element) => hasClass(element, 'viewer-sidebar')));
  const sections = elements.filter((element) => hasClass(element, 'category-section'));
  const links = elements.filter((element) => element.tag === 'a' && element.ancestors.includes(panel));
  const headings = elements.filter((element) => /^h[1-6]$/u.test(element.tag) && element.ancestors.includes(panel));
  assert.equal(headings.length, tierFiles.length);
  assert.equal(links.length, sections.length);
  assert.deepEqual(links.map((link) => link.attrs.href).sort(), sections.map((section) => `#${section.attrs.id}`).sort());
  for (const [index, heading] of headings.entries()) {
    const group = heading.ancestors.at(-1);
    const title = tierFiles[index].replace(/\.tokens\.json$/u, '').replace(/^\d+-/u, '').replaceAll('-', ' ');
    assert.equal(heading.text, `${tierFiles[index]} · ${title}`);
    assert.equal(group.attrs['aria-current'], index === 0 ? 'true' : undefined);
    assert.ok(links.some((link) => link.ancestors.includes(group)));
    for (const link of links.filter((element) => element.ancestors.includes(group))) {
      assert.ok(link.attrs.href.startsWith(`#${tierIds[index]}--`));
    }
  }
  for (const section of sections) {
    assert.equal(elements.filter((element) => element.tag === 'a' && element.attrs.href === `#${section.attrs.id}`).length, 1);
  }
});
