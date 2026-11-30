import assert from 'node:assert/strict';
import test from 'node:test';
import { TIER0_READERS, readDeclarations, buildTokenIndex, traceTokenToTierZero } from '../scripts/design-system-enforcer-gate/lib/tokens.mjs';

// Adding a reader can only add names to the tier-0 list, never remove one: for every text below, the names listed with every
// reader are a superset of the names listed with any one reader, or any two.
const commentFree = (text, source) => readDeclarations(text, source, 'tokens', ['comment-free']).map(({ reader, ...d }) => d);
const base = [
  ...commentFree(':root { --base-space-px-12: 12px; }', 'tokens.css').map((d) => ({ ...d, tierZero: true })),
  ...commentFree(':root { --sys-space-gap: var(--base-space-px-12); }', 'kit.css'),
];
const TEXTS = [
  ['css', '.a { --sys-space-gap: 13px; }'],
  ['css', '.a { --sys-space-gap: var(--base-space-px-12); }'],
  ['css', '/* .a { --sys-space-gap: 13px; } */'],
  ['css', '.a { /* --old: 1px */ --sys-space-gap: 13px; }'],
  ['css', '.a { content: "unclosed; /* --old: 1px */ --sys-space-gap: 13px; }'],
  ['css', '.a { --sys-space-gap: var(--base-space-px-12)*/* x */2; }'],
  ['css', '.a { --sys-space-gap: var(--base-space-px-12)*/13px; }'],
  ['css', '.a { --sys-space-gap/**/: 13px; }'],
  ['css', '.a { --new-gap: var(--base-space-px-12) /* note */; }'],
  ['script', 'export const S = styled.div`/* --old: 1px */ --sys-space-gap: 13px;`;'],
  ['script', 'export const S = styled.div`--sys-space-gap: var(--base-space-px-12)*/* x */2;`;'],
  ['script', 'export const T = styled.div`/* a */--sys-space-gap: 13px;`;'],
  ['script', 'export const H = () => <p>src/*</p>;\nexport const S = styled.div`--sys-space-gap: var(--base-space-px-12)*/2;`;'],
  ['script', 'export const I = () => <img src="//cdn.test/a.png" style={{"--sys-space-gap": "13px"}} />;'],
  ['script', 'export const set = (el) => { const p = "a//b"; el.style.setProperty("--sys-space-gap", "13px"); };'],
  ['script', '// el.style.setProperty("--new-gap", "var(--base-space-px-12)");'],
  ['script', 'export const G = () => <div style={{ "--sys-space-gap" /**/: "13px" }} />;'],
  ['script', 'export const A = () => <div style={{ "--new-gap": "var(--base-space-px-12)" }} />;'],
  ['script', '<template><p>Press ` to open</p></template>\n<style>.a { /* --old: 1px */ --sys-space-gap: 13px; }</style>'],
];

function listed(kind, text, readers) {
  const readings = readDeclarations(text, 'src/x', kind, readers);
  const index = buildTokenIndex([], [...base, ...readings], readers);
  const names = new Set(['--sys-space-gap', '--new-gap', '--old', ...readDeclarations(text, 'src/x', kind).map(({ name }) => name)]);
  return new Set([...names].filter((name) => !traceTokenToTierZero(index, name).reachesTierZero));
}

const subsets = TIER0_READERS.flatMap((a, i) => [[a], ...TIER0_READERS.slice(i + 1).map((b) => [a, b])]);

for (const [kind, text] of TEXTS) {
  test(`readers: every reader lists a superset of any fewer readers (${kind}: ${text.slice(0, 60)})`, () => {
    const all = listed(kind, text, TIER0_READERS);
    for (const readers of subsets) {
      for (const name of listed(kind, text, readers)) assert.ok(all.has(name), `${name} listed by ${readers} but not by all`);
    }
  });
}

test('readers: there are three, and an unknown reader is refused', () => {
  assert.deepEqual([...TIER0_READERS], ['comment-free', 'raw', 'raw-to-comment-close']);
  assert.throws(() => readDeclarations('', 'x', 'css', ['nope']), /reader/);
});
