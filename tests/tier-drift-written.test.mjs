// The files that the card writer makes: a value with no link is judged on the card, so a plain number may stand
// in them. Every other rule of the raw-value check stays. That a file says what its card says is check:generated.
// And the folder of the behavior files, which has no tier: a card of any tier may have one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const checker = path.join(project, 'scripts/check-tier-drift.cjs');
const catalogFiles = readdirSync(path.join(project, 'token_catalog')).filter((name) => name.endsWith('.tokens.json'));
const DESKTOP = 'generated/components/desktop/Card.css';
const MOBILE = 'generated/components/mobile/Card.css';
const KNOWN = '--base-space-px-12';
const COLOUR = ['#', '12', '34', '56'].join('');

// What the check says about these files next to the real catalog.
function findings(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'caelos-written-tier-'));
  try {
    mkdirSync(path.join(root, 'token_catalog'));
    for (const name of catalogFiles) cpSync(path.join(project, 'token_catalog', name), path.join(root, 'token_catalog', name));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    const result = spawnSync(process.execPath, [checker, root], { encoding: 'utf8' });
    const said = result.stderr.split('\n').filter(Boolean);
    assert.equal(result.status, said.length ? 1 : 0, result.stderr + result.stdout);
    return said;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const rule = (...lines) => `.card {\n${lines.map((line) => `  ${line};\n`).join('')}}\n`;
const refused = (lines, expected) => {
  for (const file of [DESKTOP, MOBILE]) assert.deepEqual(findings({ [file]: rule(...lines) }), expected.map((said) => `${file}:${said}`));
};

test('a plain number may stand in a written file, and so may what the app gives with what stands without it', () => {
  const text = rule('width: 100%', 'font-size: var(--host-text-size, 14px)', 'line-height: var(--host-line-height, 1.55)',
    `gap: calc(var(--host-overlap, var(${KNOWN})) * 2)`, 'font-family: var(--host-font, var(--primitives-shared-typography-family-ui))');
  assert.deepEqual(findings({ [DESKTOP]: text, [MOBILE]: text,
    'generated/components/desktop/Card.tsx': 'export const Card = () => <svg width={24} strokeWidth="1.5" />;\n' }), []);
});

test('a colour in a written file is refused, also as what stands without the app', () => {
  refused([`color: ${COLOUR}`], ['2: raw style value']);
  refused([`color: var(--host-ink, ${COLOUR})`], ['2: raw style value']);
  const file = 'generated/components/desktop/Card.tsx';
  assert.deepEqual(findings({ [file]: `export const Card = () => <path fill="${COLOUR}" />;\n` }), [`${file}:1: raw style value`]);
});

test('an unknown token in a written file is refused, also as what stands without the app', () => {
  refused(['gap: var(--no-such-token)'], ['2: unknown token --no-such-token']);
  refused(['gap: var(--host-gap, var(--no-such-token))'], ['2: unknown token --no-such-token']);
  refused(['gap: var(--host-gap)'], ['2: unknown token --host-gap']);
});

test('a fallback on any other token in a written file is refused, also inside what stands without the app', () => {
  refused([`gap: var(${KNOWN}, 3px)`], ['2: token fallback']);
  refused([`gap: var(--host-gap, var(${KNOWN}, 3px))`], ['2: token fallback']);
  refused([`gap: var(--hostile, var(${KNOWN}))`], ['2: token fallback']);
});

test('a raw font family and a comment that turns a check off are refused in a written file', () => {
  refused(['font-family: Arial'], ['2: raw font family']);
  refused(['font-family: var(--host-font, Arial)'], ['2: raw font family']);
  refused([`/* ${['token', 'ignore'].join('-')} */ width: 1px`], ['2: suppression comment']);
});

test('a plain number and a fallback stay refused in every other file', () => {
  for (const file of ['generated/components/Card.css', 'generated/components/desktop.css', 'generated/components/desktop-old/Card.css',
    'package/generated/components/desktop/Card.css', 'Generated/components/desktop/Card.css', 'src/tier-2/Card.css']) {
    assert.deepEqual(findings({ [file]: rule('width: 3px', `gap: var(--host-gap, var(${KNOWN}))`) }),
      [`${file}:2: raw style value`, `${file}:3: token fallback`]);
  }
});

test('a behavior file needs no tier, and any other file in src/ without one stays refused', () => {
  const file = 'src/behavior/overlays.shared.card.ts';
  const text = "import type { CardProps } from '../../generated/components/desktop/Card';\nexport const useBehavior = (props: CardProps) => ({ parts: {} });\n";
  assert.deepEqual(findings({ [file]: text }), []);
  for (const other of ['src/behavior.ts', 'src/behaviors/card.ts', 'src/other/behavior/card.ts', 'src/card.ts']) {
    assert.deepEqual(findings({ [other]: text }), [`${other}:1: unclassified source tier`]);
  }
});

test('every other rule stays in the folder of the behavior files', () => {
  const file = 'src/behavior/overlays.shared.card.ts';
  const style = (body) => `export const useBehavior = () => ({ parts: { root: { style: ${body} } } });\n`;
  const says = (body, ...reasons) => assert.deepEqual(findings({ [file]: style(body) }), reasons.map((reason) => `${file}:1: ${reason}`), body);
  says(`{ color: '${COLOUR}' }`, 'raw style value');
  says("{ width: '3px' }", 'raw style value');
  says("{ gap: 'var(--no-such-token)' }", 'unknown token --no-such-token');
  says(`{ gap: 'var(${KNOWN}, 3px)' }`, 'token fallback', 'raw style value');
  says("{ fontFamily: 'Arial' }", 'raw font family');
  assert.deepEqual(findings({ [file]: `// ${['token', 'ignore'].join('-')}\n` }), [`${file}:1: suppression comment`]);
});

test('the check knows each token by the name that tokens.css gives it, and by no other', () => {
  const names = [...readFileSync(path.join(project, 'generated/tokens.css'), 'utf8').matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(([, name]) => name);
  assert.ok(names.includes('--primitives-shared-menu-feather-angle'));
  assert.deepEqual(findings({ 'styles/all.css': rule(...names.map((name) => `gap: var(${name})`)) }), []);
  assert.deepEqual(findings({ 'styles/old.css': rule('rotate: var(--primitives-shared-menuFeather-angle)') }),
    ['styles/old.css:2: unknown token --primitives-shared-menuFeather-angle']);
});
