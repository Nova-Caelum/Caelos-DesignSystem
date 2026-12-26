// JavaScript port of test_design_system_enforcer_gate.py.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripComments } from '../scripts/design-system-enforcer-gate/lib/util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..');
const GATE = path.join(REPO, 'scripts', 'design-system-enforcer-gate', 'design-system-enforcer-gate.mjs');
const FIXTURE = path.join(HERE, 'fixtures', 'gate-app');
const hex = (...digits) => ['#', ...digits].join('');
const named = (...parts) => parts.join('');
const TOKEN_TEXT = hex('e', 'e', 'e', 'e', 'e', 'e');
const TOKEN_GROUND = hex('1', '0', '1', '0', '1', '0');
const TOKEN_SHADOW = hex('0', '0', '0', '0', '0', '0');
const BAD_COLOUR = hex('f', 'f', '0', '0', '0', '0');
const BAD_SHADOW = ['rgb', 'a', '(', '0', ',', '0', ',', '0', ',', '.', '4', ')'].join('');
const BAD_FILL = named('r', 'ed');

const TOKENS = `:root {
  --base-space-px-4: 4px; --base-space-px-12: 12px;
  --sys-color-text: ${TOKEN_TEXT}; --sys-color-ground: ${TOKEN_GROUND};
  --base-radius-md: 8px;
  --sys-shadow-1: 0 1px 2px ${TOKEN_SHADOW};
  --base-type-size-px-16: 16px; --base-type-weight-500: 500; --base-type-family-ui: Inter;
  --base-motion-duration-fast: 120ms; --base-motion-easing-out: cubic-bezier(0.2, 0, 0, 1);
  --base-opacity-fraction-0-5: 0.5;
}
`;

const CONFIG = {
  scan: { include: ['src/**'] },
  tokens: { css: ['tokens.css'] },
  tierZero: { css: ['tokens.css'] },
  dimensions: { size: { enabled: true }, 'z-index': { enabled: true } },
  missing: {
    gap: { severity: 'error' },
    typography: { severity: 'error' },
    motion: { severity: 'error', required: true },
  },
  kit: { requireClass: [{ id: 'button', tag: 'button', anyOf: 'kit-button' }] },
};

const GOOD_MODULE = `.row { display: flex; gap: var(--base-space-px-12); padding: var(--base-space-px-4);
  border-radius: var(--base-radius-md); font-size: var(--base-type-size-px-16); color: var(--sys-color-text);
  box-shadow: var(--sys-shadow-1); opacity: var(--base-opacity-fraction-0-5);
  transition: opacity var(--base-motion-duration-fast) var(--base-motion-easing-out); }
`;
const GOOD_TSX = `import styles from "./good.module.css";
export function Good() {
  return (<div className={styles.row}><span>Hi</span><button type="button" className={\`${'${styles.row}'} kit-button\`}>Go</button></div>);
}
`;

const makeTemp = (prefix = 'design-system-enforcer-gate-') => mkdtempSync(path.join(tmpdir(), prefix));

function writeFiles(root, files) {
  for (const [relative, body] of Object.entries(files)) {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, body);
  }
}

function invoke(root, args = []) {
  return spawnSync(process.execPath, [GATE, ...args, root], { encoding: 'utf8' });
}

function run(files, config = {}, args = [], tokens = TOKENS) {
  const root = makeTemp();
  writeFiles(root, { 'tokens.css': tokens, ...files });
  writeFileSync(path.join(root, 'ui.config.json'), JSON.stringify({ ...CONFIG, ...config }));
  const proc = invoke(root, ['--config', path.join(root, 'ui.config.json'), '--json', ...args]);
  assert.ok([0, 1].includes(proc.status), proc.stderr);
  return { code: proc.status, report: JSON.parse(proc.stdout), root };
}

const rules = (report) => new Set(report.findings.map((finding) => finding.rule));
const hasRules = (report, expected) => {
  const actual = rules(report);
  for (const rule of expected) assert.ok(actual.has(rule), `${rule} missing from ${JSON.stringify(report.findings)}`);
};

function materializeFixture() {
  const root = makeTemp('gate-app-');
  const copy = (source, destination) => {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      if (entry.name === 'README.md') continue;
      const from = path.join(source, entry.name);
      if (entry.isDirectory()) {
        copy(from, path.join(destination, entry.name));
      } else if (entry.name.endsWith('.fixture')) {
        const to = path.join(destination, entry.name.slice(0, -'.fixture'.length));
        mkdirSync(path.dirname(to), { recursive: true });
        writeFileSync(to, readFileSync(from));
      }
    }
  };
  copy(FIXTURE, root);
  return root;
}

test('(a) materialized fixture exits 1 and reports raw-equal-to-token and empty required values', () => {
  const root = materializeFixture();
  const proc = invoke(root, ['--json']);
  assert.equal(proc.status, 1, proc.stderr);
  const report = JSON.parse(proc.stdout);
  const raw = report.findings.find((finding) => finding.rule === 'spacing');
  const empty = report.findings.find((finding) => finding.rule === 'missing-motion');
  assert.equal(raw?.file, 'src/raw.css');
  assert.match(raw?.message ?? '', /12px is a hand-written spacing value.*use var\(--base-space-px-12\) \(12px\)/);
  assert.equal(empty?.file, 'src/required.tsx');
  assert.match(empty?.message ?? '', /interactive with no motion token/);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--fixture-local-space', file: 'src/raw.css', line: 4, stopsAt: '12px', stopsAtFile: 'src/raw.css',
  }]);
});

test('tier-zero chain: an app declaration shadowing a kit name stops outside tier 0', () => {
  const { report } = run({
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n',
    'src/shadow.css': ':root { --sys-space-gap: 13px; }\n.a { padding: var(--sys-space-gap); }\n',
  }, {
    tokens: { css: ['kit.css'] },
    tierZero: { css: ['tokens.css'] },
  });
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/shadow.css', line: 2, stopsAt: '13px', stopsAtFile: 'src/shadow.css',
  }]);
});

test('tier-zero chain: a kit literal is not treated as tier 0', () => {
  const { report } = run({
    'kit.css': ':root { --sys-space-gap: 13px; }\n',
    'src/source-literal.css': '.a { padding: var(--sys-space-gap); }\n',
  }, {
    tokens: { css: ['kit.css'] },
    tierZero: { css: ['tokens.css'] },
  });
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/source-literal.css', line: 1, stopsAt: '13px', stopsAtFile: 'kit.css',
  }]);
});

test('tier-zero chain: missing tierZero config publishes unavailable evidence instead of guessing', () => {
  const { report } = run({ 'src/a.css': '.a { padding: var(--base-space-px-12); }\n' }, { tierZero: null });
  assert.equal(report.namesNotReachingTier0, null);
  assert.match(report.tierZeroUnavailable, /tierZero\.css/);
});

test('tier-zero owner: gate always publishes used names whose alias chain stops above tier 0', () => {
  const { code, report } = run({
    'src/a.css': ':root { --local-space: 7px; }\n.a { padding: var(--local-space); margin: var(--missing-space); }\n',
  });
  assert.equal(code, 1);
  assert.deepEqual(report.namesNotReachingTier0, [
    { name: '--local-space', file: 'src/a.css', line: 2, stopsAt: '7px', stopsAtFile: 'src/a.css' },
    { name: '--missing-space', file: 'src/a.css', line: 2, stopsAt: null },
  ]);
});

// A used name reaches tier 0 only if every declaration of it does: every CSS rule in every file, and every value set from script.
const KIT_ALIAS = { 'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n' };
const KIT_CONFIG = { tokens: { css: ['kit.css'] }, tierZero: { css: ['tokens.css'] } };
const RAW_RULE = '.a { --sys-space-gap: 13px; padding: var(--sys-space-gap); }\n';
const ALIAS_RULE = '.b { --sys-space-gap: var(--base-space-px-12); }\n';

test('every declaration: a raw redeclaration is listed although a later rule aliases the name to tier 0', () => {
  const { report } = run({ ...KIT_ALIAS, 'src/one.css': RAW_RULE + ALIAS_RULE }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/one.css', line: 1, stopsAt: '13px', stopsAtFile: 'src/one.css',
  }]);
});

for (const [rawFile, aliasFile] of [['src/a-raw.css', 'src/b-ok.css'], ['src/b-raw.css', 'src/a-ok.css']]) {
  test(`every declaration: the result does not depend on file order (${rawFile} with ${aliasFile})`, () => {
    const { report } = run({ ...KIT_ALIAS, [rawFile]: RAW_RULE, [aliasFile]: ALIAS_RULE }, KIT_CONFIG);
    assert.deepEqual(report.namesNotReachingTier0, [{
      name: '--sys-space-gap', file: rawFile, line: 1, stopsAt: '13px', stopsAtFile: rawFile,
    }]);
  });
}

test('every declaration: a raw value set from script is listed', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/c.tsx': 'export const C = () => <div style={{ "--sys-space-gap": "13px", padding: "var(--sys-space-gap)" }} />;\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/c.tsx', line: 1, stopsAt: '13px', stopsAtFile: 'src/c.tsx',
  }]);
});

test('every declaration: a value set from script that is not a plain string cannot be traced and is listed', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/d.tsx': 'export const D = ({ gap }) => <div style={{ "--sys-space-gap": gap, padding: "var(--sys-space-gap)" }} />;\n',
    'src/e.ts': 'export const set = (el, n) => el.style.setProperty("--sys-space-gap", `${n}px`);\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/d.tsx', line: 1, stopsAt: 'gap', stopsAtFile: 'src/d.tsx', untraceable: true,
  }]);
  const template = run({
    ...KIT_ALIAS,
    'src/e.ts': 'export const set = (el, n) => el.style.setProperty("--sys-space-gap", `${n}px`);\n',
    'src/use.css': '.a { padding: var(--sys-space-gap); }\n',
  }, KIT_CONFIG).report;
  assert.deepEqual(template.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/use.css', line: 1, stopsAt: '`${n}px`', stopsAtFile: 'src/e.ts', untraceable: true,
  }]);
});

test('every declaration: a script value that is exactly a tier-0 alias reaches tier 0', () => {
  const { report } = run({
    'src/e.tsx': 'export const E = () => <div style={{ "--local-gap": "var(--base-space-px-12)", padding: "var(--local-gap)" }} />;\n',
    'src/f.ts': 'export const set = (el) => el.style.setProperty("--local-pad", "var(--base-space-px-12)");\n',
    'src/use.css': '.a { margin: var(--local-pad); }\n',
  });
  assert.deepEqual(report.namesNotReachingTier0, []);
});

test('every declaration: an alias target declared twice, once raw, makes the aliasing name fail', () => {
  const { report } = run({
    'kit.css': ':root { --sys-space-gap: var(--sys-space-mid); --sys-space-mid: 13px; }\n.theme { --sys-space-mid: var(--base-space-px-12); }\n',
    'src/a.css': '.a { padding: var(--sys-space-gap); }\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/a.css', line: 1, stopsAt: '13px', stopsAtFile: 'kit.css',
  }]);
});

test('every declaration: a declaration inside a style string in markup counts', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/v.vue': '<template><div style="--sys-space-gap: 13px; padding: var(--sys-space-gap)"></div></template>\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/v.vue', line: 1, stopsAt: '13px', stopsAtFile: 'src/v.vue',
  }]);
});

test('every declaration: a raw value under a literal computed key is listed', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/k.tsx': 'export const K = () => <div style={{ ["--sys-space-gap"]: "13px", padding: "var(--sys-space-gap)" }} />;\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/k.tsx', line: 1, stopsAt: '13px', stopsAtFile: 'src/k.tsx',
  }]);
});

test('every declaration: an alias with a fallback is not exactly var(--other) and does not reach', () => {
  const { report } = run({
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12, 13px); }\n',
    'src/a.css': '.a { padding: var(--sys-space-gap); }\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--sys-space-gap', file: 'src/a.css', line: 1, stopsAt: 'var(--base-space-px-12, 13px)', stopsAtFile: 'kit.css',
  }]);
});

test('every declaration: a tier-zero value built from var() is not a tier-0 literal', () => {
  const { report } = run(
    { 'src/a.css': '.a { padding: var(--base-space-wide); }\n' },
    {},
    [],
    `${TOKENS}:root { --base-space-wide: calc(var(--base-space-px-12) * 2); }\n`,
  );
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--base-space-wide', file: 'src/a.css', line: 1, stopsAt: 'calc(var(--base-space-px-12) * 2)', stopsAtFile: 'tokens.css',
  }]);
});

test('every declaration: a list of names in script is not a declaration', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/names.ts': 'export const names = ["--sys-space-gap", "--other-name"];\n',
    'src/a.css': '.a { padding: var(--sys-space-gap); }\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, []);
});

test('every declaration: an alias cycle does not reach tier 0', () => {
  const { report } = run({ 'src/a.css': ':root { --x-gap: var(--y-gap); --y-gap: var(--x-gap); }\n.a { padding: var(--x-gap); }\n' });
  assert.deepEqual(report.namesNotReachingTier0.filter(({ line }) => line === 2), [
    { name: '--x-gap', file: 'src/a.css', line: 2, stopsAt: '--x-gap' },
  ]);
});

// Hiding repros: declarations are read from the raw text, so text a comment stripper misreads cannot hide one.
const USE_ALIAS = { 'src/use.css': '.u { padding: var(--sys-space-gap); }\n' };
const listedNames = (files) => run({ ...KIT_ALIAS, ...USE_ALIAS, ...files }, KIT_CONFIG).report.namesNotReachingTier0.map(({ name }) => name);

test('comments: a // inside a markup attribute string does not hide a later style key', () => {
  assert.ok(listedNames({
    'src/img.tsx': 'export const I = () => <img src="//cdn.test/a.png" style={{"--sys-space-gap": "13px"}} />;\n',
  }).includes('--sys-space-gap'));
});

test('comments: a // inside a script string does not hide a later setProperty', () => {
  assert.ok(listedNames({
    'src/p.ts': 'export const set = (el) => { const p = "a//b"; el.style.setProperty("--sys-space-gap", "13px"); };\n',
  }).includes('--sys-space-gap'));
});

test('comments: a /* inside a script string does not hide a later setProperty', () => {
  assert.ok(listedNames({
    'src/q.ts': 'export const set = (el) => { const a = "a/*b"; el.style.setProperty("--sys-space-gap", "13px"); const z = "*/"; };\n',
  }).includes('--sys-space-gap'));
});

test('comments: a /* inside a CSS string does not hide a later declaration, in app CSS and in the kit', () => {
  assert.ok(listedNames({
    'src/c.css': '.a { content: "/*"; --sys-space-gap: 13px; } .b { content: "*/"; }\n',
  }).includes('--sys-space-gap'));
  assert.ok(listedNames({
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n.k { content: "/*"; --sys-space-gap: 13px; } .l { content: "*/"; }\n',
  }).includes('--sys-space-gap'));
});

test('comments: a // inside a template literal does not hide a later setProperty', () => {
  assert.ok(listedNames({
    'src/t.ts': 'export const set = (el) => { const u = `//cdn.test`; el.style.setProperty("--sys-space-gap", "13px"); };\n',
  }).includes('--sys-space-gap'));
});

test('comments: an escaped quote does not end the string before its //', () => {
  assert.ok(listedNames({
    'src/e.ts': 'export const set = (el) => { const s = "say \\"hi\\" //"; el.style.setProperty("--sys-space-gap", "13px"); };\n',
  }).includes('--sys-space-gap'));
});

// Rule change: declarations are now read from the raw text, so the commented declaration of --other-gap counts. This test
// used to assert that it was ignored.
test('comments: an unterminated string keeps the rest of its line, and a declaration in a real comment on the next line counts', () => {
  const names = listedNames({
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); --other-gap: var(--base-space-px-12); }\n',
    'src/other.css': '.o { margin: var(--other-gap); }\n',
    'src/u.ts': 'export const s = \'unclosed // el.style.setProperty("--sys-space-gap", "13px");\n// el.style.setProperty("--other-gap", "14px");\n',
  });
  assert.ok(names.includes('--sys-space-gap'), JSON.stringify(names));
  assert.ok(names.includes('--other-gap'), JSON.stringify(names));
  assert.ok(listedNames({
    'src/j.tsx': 'export const J = () => <><p>Don\'t // worry</p><div style={{"--sys-space-gap": "13px"}} /></>;\n',
  }).includes('--sys-space-gap'));
});

test('comments: a // in markup text after a tag does not hide a later style key', () => {
  assert.ok(listedNames({
    'src/jsx.tsx': 'export const X = () => <><p>see // here</p><div style={{"--sys-space-gap": "13px"}} /></>;\n',
  }).includes('--sys-space-gap'));
});

test('comments: markup text with /* before a style key, closed by a later JSDoc block, does not hide the key', () => {
  assert.ok(listedNames({
    'src/help.tsx': [
      'export function Help() {',
      '  return (',
      '    <section>',
      '      <p>Pick a folder such as src/*</p>',
      '      <div style={{ "--sys-space-gap": "13px", padding: "var(--sys-space-gap)" }} />',
      '    </section>',
      '  );',
      '}',
      '',
      '/** Shown on the settings screen. */',
      'export const label = "Help";',
      '',
    ].join('\n'),
  }).includes('--sys-space-gap'));
});

test('comments: a // in markup text after an expression does not hide a later style key', () => {
  assert.ok(listedNames({
    'src/n.tsx': 'export const N = ({ n }) => <><p>{n} a // b</p><i style={{"--sys-space-gap": "13px"}} /></>;\n',
  }).includes('--sys-space-gap'));
});

test('comments: a division read as a regular expression does not hide a later setProperty', () => {
  assert.ok(listedNames({
    'src/div.ts': 'export const set = (el, a) => { const x = a++ / 2; const s = "a/b // c"; el.style.setProperty("--sys-space-gap", "13px"); };\n',
  }).includes('--sys-space-gap'));
});

test('comments: an unquoted url() or a regular expression holding an opener does not hide a later declaration', () => {
  assert.ok(listedNames({
    'src/url.css': '.a { background: url(a/*b.png); --sys-space-gap: 13px; } .b { background: url(c*/d.png); }\n',
  }).includes('--sys-space-gap'));
  assert.ok(listedNames({
    'src/re.ts': 'export const set = (el, s) => { s.replace(/"/g, "a//b"); el.style.setProperty("--sys-space-gap", "13px"); };\n',
  }).includes('--sys-space-gap'));
});

// Rule change: declarations are now read from the raw text, so a declaration inside a real comment counts. This test used to
// assert the opposite. Reading a commented declaration can only add a name to the list; it can never let a raw value through.
test('comments: a declaration inside a real comment now counts', () => {
  for (const [file, body] of Object.entries({
    'src/f1.ts': '// el.style.setProperty("--sys-space-gap", "13px");\nexport const x = 1;\n',
    'src/f2.ts': '/* el.style.setProperty("--sys-space-gap", "13px"); */\nexport const y = 1;\n',
    'src/f3.tsx': 'export const F = () => <div>{/* <i style={{"--sys-space-gap": "13px"}} /> */}</div>;\n',
    'src/f4.css': '/* .a { --sys-space-gap: 13px; } */\n.b { color: inherit; }\n',
    'src/f5.ts': 'export const u = "https://x.test"; // el.style.setProperty("--sys-space-gap", "13px");\n',
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n/* .k { --sys-space-gap: 13px; } */\n',
  })) {
    assert.ok(listedNames({ [file]: body }).includes('--sys-space-gap'), file);
  }
});

test('comments: a comment between a name and its value does not hide the declaration', () => {
  for (const [file, body] of Object.entries({
    'src/g1.css': '.a { --sys-space-gap/**/: 13px; }\n',
    'src/g2.tsx': 'export const G = () => <div style={{ "--sys-space-gap" /**/: "13px" }} />;\n',
    'src/g3.ts': 'export const set = (el) => el.style.setProperty("--sys-space-gap" /**/, "13px");\n',
    'src/g4.ts': 'export const set = (el) => el.style.setProperty(/**/ "--sys-space-gap", "13px");\n',
  })) {
    assert.ok(listedNames({ [file]: body }).includes('--sys-space-gap'), file);
  }
});

// A declaration written inside a comment must not swallow the real one after it: its value stops at the comment's `*/`.
// The comment-free pass cannot rescue these, because the comment is kept as text (a stray backtick, or CSS in a template).
for (const [file, body] of Object.entries({
  'src/p.vue': '<template><p>Press ` to open the console</p></template>\n<style>.a { /* --old: 1px */ --sys-space-gap: 13px; }</style>\n',
  'src/p.svelte': '<p>Press ` to open</p>\n<style>.a { /* --old: 1px */ --sys-space-gap: 13px; }</style>\n',
})) {
  test(`comments: a commented declaration in a style block after a stray backtick in markup text does not hide the next one (${file})`, () => {
    assert.ok(listedNames({ [file]: body }).includes('--sys-space-gap'));
  });
}

test('comments: a commented declaration in a styled template does not hide the next one', () => {
  assert.ok(listedNames({
    'src/s.tsx': 'export const S = styled.div`/* --old: 1px */ --sys-space-gap: 13px;`;\n',
  }).includes('--sys-space-gap'));
});

test('comments: a declaration straight after a comment\'s */ in a template is read', () => {
  assert.ok(listedNames({
    'src/t.tsx': 'export const T = styled.div`/* a */--sys-space-gap: 13px;`;\n',
  }).includes('--sys-space-gap'));
});

// A `*/` inside a value is not always a comment closing: `*` then `/*` is a multiplication followed by a comment. No reading
// replaces another, so the reading that runs on past it still fails the name.
for (const [shape, value] of [['multiplication then a comment', 'var(--base-space-px-12)*/* x */2'], ['star slash then a length', 'var(--base-space-px-12)*/13px']]) {
  for (const [where, files] of Object.entries({
    'app CSS': { 'src/m.css': `.a { --sys-space-gap: ${value}; }\n` },
    'kit CSS': { 'kit.css': `:root { --sys-space-gap: ${value}; }\n` },
    'styled template': { 'src/s.tsx': `export const S = styled.div\`--sys-space-gap: ${value};\`;\n` },
    'Vue style block': { 'src/p.vue': `<template><p>x</p></template>\n<style>.a { --sys-space-gap: ${value}; }</style>\n` },
  })) {
    test(`readings: a value with ${shape} is listed (${where})`, () => {
      assert.ok(listedNames(files).includes('--sys-space-gap'));
    });
  }
}

test('readings: a commented declaration does not hide the next one when the comment-free read keeps it as text (app and kit CSS)', () => {
  assert.ok(listedNames({
    'src/c.css': '.a { content: "unclosed; /* --old: 1px */ --sys-space-gap: 13px; }\n',
  }).includes('--sys-space-gap'), 'app CSS');
  assert.ok(listedNames({
    'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n.k { content: "unclosed; /* --old: 1px */ --sys-space-gap: 13px; }\n',
  }).includes('--sys-space-gap'), 'kit CSS');
});

test('readings: a misread markup comment that closes inside a value does not hide the value', () => {
  assert.ok(listedNames({
    'src/h.tsx': 'export const H = () => <p>src/*</p>;\nexport const S = styled.div`--sys-space-gap: var(--base-space-px-12)*/2;`;\n',
  }).includes('--sys-space-gap'));
});

// A name declared only inside a comment is read by the raw readers but not by the comment-free one. Every reader must read a
// declaration of the name, so a commented alias cannot make a name reach that no reader-independent declaration supports.
for (const [where, files] of Object.entries({
  'app CSS': { 'src/c.css': '/* .a { --x-gap: var(--base-space-px-12); } */\n.b { padding: var(--x-gap); }\n' },
  'kit CSS': { 'kit.css': ':root { --sys-space-gap: var(--base-space-px-12); }\n/* :root { --x-gap: var(--base-space-px-12); } */\n', 'src/c.css': '.b { padding: var(--x-gap); }\n' },
  script: { 'src/c.ts': '// el.style.setProperty("--x-gap", "var(--base-space-px-12)");\nexport const s = "var(--x-gap)";\n' },
})) {
  test(`readings: a name declared only inside a comment is listed (${where})`, () => {
    assert.ok(listedNames(files).includes('--x-gap'));
  });
}

// The comment-free reader starts a declaration only where main does. A name written straight after `/` or `*` must not let
// the raw readers' wider start swallow the declaration that follows it in every reading.
for (const [sep, where, files] of [['/', '*'], ['*', '/']].flatMap(([sep]) => Object.entries({
  'markup text': { 'src/h.tsx': `export const H = () => <p>path${sep}--sys-tmp: x --sys-space-gap: 13px</p>;\n` },
  'a string message': { 'src/m.ts': `export const msg = "see a${sep}--sys-tmp: x --sys-space-gap: 13px";\n` },
  'a styled template': { 'src/s.tsx': `export const S = styled.div\`a${sep}--sys-tmp: x --sys-space-gap: 13px;\`;\n` },
  'a style attribute': { 'src/a.vue': `<template><div style="a${sep}--sys-tmp: x --sys-space-gap: 13px"></div></template>\n` },
  'a Vue style block': { 'src/b.vue': `<template><p>x</p></template>\n<style>.a { a${sep}--sys-tmp: x --sys-space-gap: 13px; }</style>\n` },
}).map(([where, files]) => [sep, where, files]))) {
  test(`readings: a declaration after a name written straight after ${sep} is listed (${where})`, () => {
    assert.ok(listedNames(files).includes('--sys-space-gap'));
  });
}

// Token-file (DTCG) declarations are structured, not read from text: each one counts as read by every reader.
test('readings: a name declared only by a token-file alias to tier 0 reaches tier 0', () => {
  const { report } = run({
    't.json': JSON.stringify({ x: { gap: { $type: 'dimension', $value: 'var(--base-space-px-12)' } } }),
    'src/use.css': '.u { margin: var(--x-gap); }\n',
  }, { tokens: { css: [], dtcg: ['t.json'] }, tierZero: { css: ['tokens.css'] } });
  assert.ok(!report.namesNotReachingTier0.some(({ name }) => name === '--x-gap'), JSON.stringify(report.namesNotReachingTier0));
});

test('tier-zero set: a literal that appears only inside a comment in the tier-zero source is not tier 0', () => {
  const { report } = run(
    { 'src/a.css': '.a { padding: var(--base-space-px-13); }\n' },
    {},
    [],
    `${TOKENS}/* :root { --base-space-px-13: 13px; } */\n`,
  );
  assert.deepEqual(report.namesNotReachingTier0, [{
    name: '--base-space-px-13', file: 'src/a.css', line: 1, stopsAt: '13px', stopsAtFile: 'tokens.css',
  }]);
});

test('comments: a declaration in a file with CRLF line endings is listed at the right line', () => {
  const { report } = run({
    ...KIT_ALIAS,
    'src/crlf.tsx': 'export const A = () => (\r\n  // style={{"--sys-space-gap": "13px"}}\r\n  <div style={{ padding: "var(--sys-space-gap)" }} />\r\n);\r\n',
    'src/crlf.css': '/* a */\r\n.a {\r\n  --sys-pad: 13px;\r\n  padding: var(--sys-pad);\r\n}\r\n',
  }, KIT_CONFIG);
  assert.deepEqual(report.namesNotReachingTier0, [
    { name: '--sys-pad', file: 'src/crlf.css', line: 4, stopsAt: '13px', stopsAtFile: 'src/crlf.css' },
    { name: '--sys-space-gap', file: 'src/crlf.tsx', line: 3, stopsAt: '13px', stopsAtFile: 'src/crlf.tsx' },
  ]);
});

test('comments: a finding after a multi-line block comment keeps its line number', () => {
  const { report } = run({
    'src/lines.css': '/* a "quoted\n   it\'s // still a comment\n */\n.a { padding: 13px; }\n',
    'src/lines.tsx': '/* one\n   two */\nexport const A = () => <div style={{ padding: "13px" }} />;\n',
  }, { missing: { gap: { severity: 'off' }, typography: { severity: 'off' }, motion: { severity: 'off' } } });
  assert.deepEqual(
    report.findings.filter(({ rule }) => rule === 'spacing').map(({ file, line }) => [file, line]),
    [['src/lines.css', 4], ['src/lines.tsx', 3]],
  );
});

test('comments: stripping keeps every offset and newline', () => {
  const sample = 'a = "//x"; /* one\n two */ b = `/*${c}*/`; // end\nurl(//cdn) \'it\\\'s\' /re\\/"/;\n';
  for (const line of [true, false]) {
    const out = stripComments(sample, { line });
    assert.equal(out.length, sample.length);
    assert.deepEqual([...out].map((c, i) => c === '\n' ? i : -1).filter((i) => i >= 0), [...sample].map((c, i) => c === '\n' ? i : -1).filter((i) => i >= 0));
  }
});

test('(b) clean materialized fixture exits 0', () => {
  const root = materializeFixture();
  writeFileSync(path.join(root, 'src', 'raw.css'), `.raw { padding: var(--base-space-px-12); }
.motion { transition: opacity var(--base-motion-duration-fast) var(--base-motion-easing-out); }
`);
  writeFileSync(path.join(root, 'src', 'required.tsx'), 'export const Required = () => <button type="button" className="motion">Save</button>;\n');
  const proc = invoke(root, ['--json']);
  assert.equal(proc.status, 0, proc.stderr);
  const report = JSON.parse(proc.stdout);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.namesNotReachingTier0, []);
});

test('(c) bad config exits 2', () => {
  const root = materializeFixture();
  writeFileSync(path.join(root, 'design-system-enforcer-gate.config.json'), '{ invalid');
  const proc = invoke(root, ['--json']);
  assert.equal(proc.status, 2);
  assert.match(proc.stderr, /design-system-enforcer-gate:/);
});

test('test_clean_component_passes: clean component passes', () => {
  const { code, report } = run({ 'src/good.module.css': GOOD_MODULE, 'src/good.tsx': GOOD_TSX });
  assert.equal(code, 0);
  assert.deepEqual(report.findings, []);
});

const CSS_CASES = [
  ['colour', `color: ${BAD_COLOUR};`, 'color: var(--sys-color-text);'],
  ['spacing', 'padding: 13px;', 'padding: var(--base-space-px-12);'],
  ['radius', 'border-radius: 5px;', 'border-radius: var(--base-radius-md);'],
  ['shadow', `box-shadow: 0 2px 4px ${BAD_SHADOW};`, 'box-shadow: var(--sys-shadow-1);'],
  ['typography', 'font-size: 15px;', 'font-size: var(--base-type-size-px-16);'],
  ['motion', 'transition: opacity 200ms ease-in;', 'transition: opacity var(--base-motion-duration-fast) var(--base-motion-easing-out);'],
  ['opacity', 'opacity: 0.4;', 'opacity: var(--base-opacity-fraction-0-5);'],
  ['size', 'width: 37px;', 'width: auto;'],
  ['z-index', 'z-index: 7;', 'z-index: 0;'],
  ['fallback', 'padding: var(--base-space-px-4, 3px);', 'padding: var(--base-space-px-4);'],
  ['undefined', 'padding: var(--no-such-token);', 'padding: var(--base-space-px-4);'],
  ['icon-fill', `fill: ${BAD_FILL};`, 'fill: none;'],
];

for (const [rule, bad, good] of CSS_CASES) {
  test(`test_css_rule[${rule}]: violation fails and clean value passes`, () => {
    let result = run({ 'src/a.css': `.a { ${bad} }\n` });
    assert.equal(result.code, 1);
    assert.ok(rules(result.report).has(rule), JSON.stringify(result.report.findings));
    const hit = result.report.findings.find((finding) => finding.rule === rule);
    assert.equal(hit.file, 'src/a.css');
    assert.equal(hit.line, 1);
    result = run({ 'src/a.css': `.a { ${good} }\n` });
    assert.equal(result.code, 0);
    assert.deepEqual(result.report.findings, []);
  });
}

test('test_wrong_token_family_is_a_violation: wrong token family is a violation', () => {
  const { code, report } = run({ 'src/a.css': '.a { padding: var(--sys-color-text); }\n' });
  assert.equal(code, 1);
  assert.ok(rules(report).has('spacing'));
  assert.match(report.findings[0].message, /not one of the spacing token families/);
});

test('test_output_line_format_and_nearest_token: output line format includes nearest token', () => {
  const root = makeTemp();
  writeFiles(root, { 'tokens.css': TOKENS, 'src/a.css': '.a { padding: 13px; }\n', 'ui.config.json': JSON.stringify(CONFIG) });
  const proc = invoke(root, ['--config', path.join(root, 'ui.config.json')]);
  assert.equal(proc.status, 1);
  const line = proc.stdout.split('\n').find((item) => item.includes('[spacing]'));
  assert.match(line, /^\s+src\/a\.css:1  \[spacing\] .+ — .+var\(--base-space-px-12\)/);
  assert.match(proc.stdout, /names not reaching tier 0: 0/);
});

test('test_dtcg_token_source_and_nearest: DTCG token source supplies nearest token', () => {
  const dtcg = { base: { space: { 'px-12': { $type: 'dimension', $value: { value: 12, unit: 'px' } }, alias: { $type: 'dimension', $value: '{base.space.px-12}' } } } };
  const config = { tokens: { css: [], dtcg: ['tokens.json'] }, missing: { gap: { severity: 'off' }, typography: { severity: 'off' }, motion: { severity: 'off', required: false } } };
  const { code, report } = run({ 'tokens.json': JSON.stringify(dtcg), 'src/a.css': '.a { padding: 13px; margin: var(--base-space-px-12); gap: var(--base-space-alias); }\n' }, config);
  const messages = report.findings.map((finding) => finding.message);
  assert.equal(code, 1);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /var\(--base-space-px-12\)/);
});

const MISSING_OFF = { gap: { severity: 'off' }, typography: { severity: 'off' }, motion: { severity: 'off', required: false } };

test('test_tailwind_arbitrary_values: Tailwind arbitrary values fail bad and pass good', () => {
  const config = { missing: MISSING_OFF };
  let result = run({ 'src/a.tsx': `export const A = () => <div className="p-[13px] text-[${BAD_COLOUR}]">x</div>;\n` }, config);
  assert.equal(result.code, 1);
  hasRules(result.report, ['spacing', 'colour']);
  result = run({ 'src/a.tsx': 'export const A = () => <div className="p-[var(--base-space-px-12)] text-[length:var(--base-type-size-px-16)]">x</div>;\n' }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_inline_style_objects: inline style objects fail bad and pass good', () => {
  const config = { missing: MISSING_OFF };
  let result = run({ 'src/a.tsx': 'export const A = () => <div style={{ padding: "13px", paddingLeft: `calc(var(--base-space-px-12) * ${depth})` }} />;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(result.report.findings.map((finding) => finding.rule), ['spacing']);
  result = run({ 'src/a.tsx': 'export const A = () => <div style={{ padding: "var(--base-space-px-12)", paddingLeft: `calc(var(--base-space-px-12) * ${depth})` }} />;\n' }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_panda_escape_hatch_and_token_names: Panda escape hatch and token names fail bad and pass good', () => {
  const config = { styledObjects: { enabled: true, panda: true, shorthands: true } };
  let result = run({ 'src/a.ts': `export const s = css({ padding: '[13px]', bg: '[${BAD_COLOUR}]' });\n` }, config);
  assert.equal(result.code, 1);
  hasRules(result.report, ['spacing', 'colour']);
  result = run({ 'src/a.ts': "export const s = css({ padding: '4', bg: 'sys.ground', margin: '[var(--base-space-px-12)]' });\n" }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_icon_svg_and_import: icon SVG, imports, allowed component, and fill are judged', () => {
  const config = { missing: MISSING_OFF };
  let result = run({ 'src/a.tsx': 'export const A = () => <svg viewBox="0 0 1 1"><path d="M0 0L1 1" /></svg>;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['icon-svg']));
  result = run({ 'src/a.tsx': 'import { FaBeer } from "react-icons/fa";\nexport const A = () => <FaBeer />;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['icon-import']));
  result = run({ 'src/a.tsx': 'import { Brain } from "lucide-react";\nexport const A = () => <Brain />;\n' }, config);
  assert.equal(result.code, 0);
  result = run({ 'src/a.tsx': `import { Brain } from "lucide-react";\nexport const A = () => <Brain fill="${BAD_FILL}" />;\n` }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['icon-fill']));
});

test('test_kit_class_required: kit class is required', () => {
  const config = { missing: MISSING_OFF };
  let result = run({ 'src/a.tsx': 'export const A = () => <button>x</button>;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['button']));
  result = run({ 'src/a.tsx': 'export const A = () => <button className="kit-button">x</button>;\n' }, config);
  assert.equal(result.code, 0);
});

function only(rule, severity = 'error') {
  const missing = Object.fromEntries(Object.entries(MISSING_OFF).map(([key, value]) => [key, { ...value }]));
  const key = { 'missing-gap': 'gap', 'missing-typography': 'typography', 'missing-motion': 'motion' }[rule];
  missing[key] = { severity, ...(key === 'motion' ? { required: true } : {}) };
  return { missing };
}

test('test_missing_gap: missing gap fails, token gap passes, and one child needs no gap', () => {
  const tsx = 'import s from "./a.module.css";\nexport const A = () => <div className={s.row}><i /><b /></div>;\n';
  let result = run({ 'src/a.module.css': '.row { display: flex; }\n', 'src/a.tsx': tsx }, only('missing-gap'));
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['missing-gap']));
  result = run({ 'src/a.module.css': '.row { display: flex; gap: var(--base-space-px-4); }\n', 'src/a.tsx': tsx }, only('missing-gap'));
  assert.equal(result.code, 0);
  result = run({ 'src/a.module.css': '.row { display: flex; }\n', 'src/a.tsx': 'import s from "./a.module.css";\nexport const A = () => <div className={s.row}><i /></div>;\n' }, only('missing-gap'));
  assert.equal(result.code, 0);
});

test('test_missing_typography: missing typography fails and token typography passes', () => {
  let result = run({ 'src/a.tsx': 'export const A = () => <p>text</p>;\n' }, only('missing-typography'));
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['missing-typography']));
  result = run({ 'src/a.module.css': '.t { font-size: var(--base-type-size-px-16); }\n', 'src/a.tsx': 'import s from "./a.module.css";\nexport const A = () => <p className={s.t}>text</p>;\n' }, only('missing-typography'));
  assert.equal(result.code, 0);
});

test('test_missing_motion: missing motion fails and token motion passes', () => {
  const config = { ...only('missing-motion'), kit: { requireClass: [] } };
  let result = run({ 'src/a.tsx': 'export const A = () => <button className="kit-button">x</button>;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['missing-motion']));
  result = run({ 'src/a.module.css': '.b { transition: opacity var(--base-motion-duration-fast) var(--base-motion-easing-out); }\n', 'src/a.tsx': 'import s from "./a.module.css";\nexport const A = () => <button className={s.b}>x</button>;\n' }, config);
  assert.equal(result.code, 0);
});

test('test_missing_rule_severity_warn_does_not_fail: missing-rule warning does not fail unless strict', () => {
  let result = run({ 'src/a.tsx': 'export const A = () => <p>text</p>;\n' }, only('missing-typography', 'warn'));
  assert.equal(result.code, 0);
  assert.equal(result.report.warnings, 1);
  assert.deepEqual(rules(result.report), new Set(['missing-typography']));
  result = run({ 'src/a.tsx': 'export const A = () => <p>text</p>;\n' }, only('missing-typography', 'warn'), ['--strict']);
  assert.equal(result.code, 1);
});

test('test_exemption_with_reason_passes_and_prints_reason: exemption with reason passes and reports reason', () => {
  const src = 'export const A = () => <div data-ui-exempt="third-party widget sizing" style={{ padding: "13px" }} />;\n';
  const { code, report } = run({ 'src/a.tsx': src }, only('missing-gap'));
  assert.equal(code, 0);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.exempt.map((entry) => entry.reason), ['third-party widget sizing']);
});

test('test_old_kit_exempt_attribute_is_accepted: old kit exemption attribute is accepted', () => {
  const { code, report } = run({ 'src/a.tsx': 'export const A = () => <button data-kit-exempt="native picker">x</button>;\n' }, only('missing-gap'));
  assert.equal(code, 0);
  assert.equal(report.exempt[0].reason, 'native picker');
});

test('test_exemption_without_reason_is_itself_a_violation: exemption without reason is a violation', () => {
  const { code, report } = run({ 'src/a.tsx': 'export const A = () => <div data-ui-exempt style={{ padding: "13px" }} />;\n' }, only('missing-gap'));
  assert.equal(code, 1);
  hasRules(report, ['exempt-reason', 'spacing']);
});

test('test_css_comment_exemption: CSS comment exemption passes', () => {
  const { code, report } = run({ 'src/a.css': '.a {\n  padding: 13px; /* ui-exempt: legacy embed */\n}\n' });
  assert.equal(code, 0);
  assert.equal(report.exempt[0].rule, 'spacing');
});

test('test_vue_file: Vue file fails bad and passes good', () => {
  const config = { scan: { include: ['src/**'], types: ['vue'] } };
  const bad = '<template><div class="row"><p>a</p><p>b</p></div></template>\n<style>.row { display: flex; padding: 13px; }</style>\n';
  const good = '<template><div class="row"><p>a</p><p>b</p></div></template>\n<style>.row { display: flex; gap: var(--base-space-px-12); padding: var(--base-space-px-4); font-size: var(--base-type-size-px-16); }</style>\n';
  let result = run({ 'src/a.vue': bad }, config);
  assert.equal(result.code, 1);
  hasRules(result.report, ['spacing', 'missing-gap', 'missing-typography']);
  result = run({ 'src/a.vue': good }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_svelte_file: Svelte file fails bad and passes good', () => {
  const config = { scan: { include: ['src/**'], types: ['svelte'] } };
  const bad = '<div class="row"><svg viewBox="0 0 1 1"></svg><p>b</p></div>\n<style>.row { display: grid; margin: 5px; }</style>\n';
  const good = '<div class="row"><p>a</p><p>b</p></div>\n<style>.row { display: grid; gap: var(--base-space-px-12); margin: var(--base-space-px-4); font-size: var(--base-type-size-px-16); }</style>\n';
  let result = run({ 'src/a.svelte': bad }, config);
  assert.equal(result.code, 1);
  hasRules(result.report, ['spacing', 'missing-gap', 'icon-svg']);
  result = run({ 'src/a.svelte': good }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_kit_wrapper_and_project_rules: kit wrapper and project rules fail bad and pass good', () => {
  const config = {
    missing: MISSING_OFF,
    kit: {
      requireWrapper: [{ id: 'field', class: 'kit-input__control', wrapperAnyOf: '\\bkit-input\\b', alsoAnyOf: '\\bkit-cloud\\b' }],
      projectRequires: [{ id: 'graph', anyOf: 'kit-material-graph' }],
    },
  };
  let result = run({ 'src/a.tsx': 'export const A = () => <div className="kit-input"><input className="kit-input__control" /></div>;\n' }, config);
  assert.equal(result.code, 1);
  assert.deepEqual(rules(result.report), new Set(['field', 'graph']));
  result = run({ 'src/a.tsx': 'export const A = () => <div className="kit-material-graph"><div className="kit-input kit-cloud"><input className="kit-input__control" /></div></div>;\n' }, config);
  assert.equal(result.code, 0, JSON.stringify(result.report.findings));
});

test('test_cli_refuses_missing_directory: CLI refuses missing directory with exit 2', () => {
  const root = makeTemp();
  const proc = invoke(path.join(root, 'nope'));
  assert.equal(proc.status, 2);
});

// Catalog glyphs and catalog tokens: what an app takes from this package is not the app's own.
const GLYPH = 'caelos-design-system-catalog/glyphs/ColorPalette/default.svg';
const CATALOG_IMPORT = '@import "caelos-design-system-catalog/tokens.css";\n';
// A name that generated/tokens.css defines and the fixture token sources do not.
const CATALOG_TOKEN = '--primitives-shared-icon-stroke-weight-default';
const STROKE_CSS = `.glyph svg { stroke-width: var(${CATALOG_TOKEN}); }\n`;
const svgImport = (spec) => ({ 'src/a.ts': `import glyph from "${spec}";\nexport const a = glyph;\n` });

test('catalog glyph: an import of an authored glyph is allowed, with or without a query', () => {
  for (const spec of [GLYPH, `${GLYPH}?raw`]) {
    const { code, report } = run(svgImport(spec));
    assert.equal(code, 0, JSON.stringify(report.findings));
  }
});

test('catalog glyph: every other .svg import and a raw <svg> still fail', () => {
  const specs = [
    './logo.svg',
    'some-icons/glyphs/ColorPalette/default.svg',
    `../node_modules/${GLYPH}?raw`,
    `./${GLYPH}`,
    'caelos-design-system-catalog/assets/icons/authored/ColorPalette/default.svg',
    'caelos-design-system-catalog/glyphs/NoSuchGlyph/default.svg?raw',
    'caelos-design-system-catalog/glyphs/colorpalette/default.svg',
    'caelos-design-system-catalog/glyphs/../main-chat/main-chat.svg',
  ];
  for (const spec of specs) {
    const { report } = run(svgImport(spec));
    assert.deepEqual(rules(report), new Set(['icon-svg']), spec);
  }
  const { report } = run({ 'src/a.tsx': 'export const A = () => <svg viewBox="0 0 1 1"><path d="M0 0L1 1" /></svg>;\n' }, { missing: MISSING_OFF });
  assert.deepEqual(rules(report), new Set(['icon-svg']));
});

test('catalog tokens: a catalog name is defined when the app CSS imports tokens.css', () => {
  for (const line of [CATALOG_IMPORT, "@import url('caelos-design-system-catalog/tokens.css');\n"]) {
    const { code, report } = run({ 'src/globals.css': line, 'src/glyph.module.css': STROKE_CSS });
    assert.equal(code, 0, JSON.stringify(report.findings));
  }
});

test('catalog tokens: a made-up name still fails with the import', () => {
  const { report } = run({ 'src/globals.css': CATALOG_IMPORT, 'src/a.module.css': '.a { stroke-width: var(--no-such-token); }\n' });
  assert.deepEqual(rules(report), new Set(['undefined']));
});

test('catalog tokens: without a real import of that file nothing changes', () => {
  const imports = [
    '',
    `/* ${CATALOG_IMPORT.trim()} */\n`,
    '@import "./caelos-design-system-catalog/tokens.css";\n',
    '@import "caelos-design-system-catalog/tailwind-theme.css";\n',
    '.x::after { content: "@import \'caelos-design-system-catalog/tokens.css\'"; }\n',
  ];
  for (const line of imports) {
    const { report } = run({ 'src/globals.css': line, 'src/glyph.module.css': STROKE_CSS });
    assert.deepEqual(rules(report), new Set(['undefined']), line);
  }
});

test('catalog tokens: only the "is it defined" rule reads them', () => {
  const css = `${STROKE_CSS}.a { padding: ${named('16', 'px')}; color: ${BAD_COLOUR}; font-size: var(${CATALOG_TOKEN}); }\n`;
  const without = run({ 'src/globals.css': '', 'src/a.module.css': css }).report;
  const withImport = run({ 'src/globals.css': CATALOG_IMPORT, 'src/a.module.css': css }).report;
  assert.equal(withImport.tokens, without.tokens);
  assert.deepEqual(withImport.namesNotReachingTier0, without.namesNotReachingTier0);
  assert.deepEqual(withImport.findings, without.findings.filter((finding) => finding.rule !== 'undefined'));
});

// ---------------------------------------------------------------- an element that a page passes through a prop

const NO_MISSING = { missing: MISSING_OFF };
const BAD_BUTTON = '<button type="button">x</button>';
const GOOD_BUTTON = '<button type="button" className="kit-button">x</button>';
const page = (markup) => ({ 'src/a.tsx': `import s from "./a.module.css";\nexport const A = ({ on, rows }) => (\n  ${markup}\n);\n` });
const found = ({ report }) => report.findings.map(({ rule, line }) => `${rule} ${line}`);

for (const [how, body, times = 1] of [
  ['one thing', (button) => button],
  ['a list', (button) => `[${button}, <b key="b" />, ${button}]`, 2],
  ['a condition', (button) => `on ? ${button} : null`],
  ['a short condition', (button) => `on && ${button}`],
  ['.map()', (button) => `rows.map((row) => ${button})`],
  ['a function', (button) => `() => { return ${button}; }`],
  ['a list of tabs', (button) => `[{ title: "One", panel: ${button} }]`],
  ['a fragment', (button) => `<>${button}${button}</>`, 2],
  ['a prop inside the prop', (button) => `<Row icon={${button}} />`],
  ['a text with an apostrophe', (button) => `<p>Don't go{${button}}</p>`],
]) {
  test(`an element in a prop is read: ${how}`, () => {
    for (const owner of [(slot) => `<Tab body={${slot}} />`, (slot) => `<Tab {...{ body: ${slot} }} />`]) {
      // The button after the component is on a line of its own: the reader has to find the end of the prop.
      const at = (button) => found(run(page(`<main>\n${owner(body(button))}\n${button}\n</main>`), NO_MISSING));
      assert.deepEqual(at(BAD_BUTTON), [...Array(times).fill('button 4'), 'button 5']);
      assert.deepEqual(at(GOOD_BUTTON), []);
    }
  });
}

test('an element with an apostrophe in a prop is still read itself', () => {
  assert.deepEqual(found(run(page("<button title={<b>Don't</b>}>x</button>"), NO_MISSING)), ['button 3']);
});

test('an element in a prop: a raw <svg> there is refused too', () => {
  assert.deepEqual(found(run(page('<Tab icon={<svg viewBox="0 0 1 1" />} />'), NO_MISSING)), ['icon-svg 3']);
});

test('an element in a prop is no child of the layout, and its own children are', () => {
  const at = (markup) => found(run({ ...page(markup), 'src/a.module.css': '.row { display: flex; }\n' }, only('missing-gap')));
  assert.deepEqual(at('<div className={s.row} title={<b />}><i /></div>'), []);
  assert.deepEqual(at('<div className={s.row} title={<><b /><b /></>}><i /></div>'), []);
  assert.deepEqual(at('<div className={s.row} title={<b />}><i /><i /></div>'), ['missing-gap 3']);
  assert.deepEqual(at('<Tab body={<div className={s.row}><i /><i /></div>} />'), ['missing-gap 3']);
  assert.deepEqual(at('<Tab body={<div className={s.row}>{rows.map((row) => <i key={row} />)}</div>} />'), ['missing-gap 3']);
});

test('the parent of an element in a prop is the component that has the prop', () => {
  const field = { ...NO_MISSING, kit: { requireWrapper: [{ id: 'field', class: 'kit-input__control', wrapperAnyOf: '\\bkit-input(?![_-])' }] } };
  const input = '<input className="kit-input__control" />';
  assert.deepEqual(found(run(page(`<div className="kit-input"><Tab body={${input}} /></div>`), field)), []);
  assert.deepEqual(found(run(page(`<Tab className="kit-input" body={<>${input}</>} />`), field)), []);
  assert.deepEqual(found(run(page(`<main><div className="kit-input" /><Tab body={${input}} /></main>`), field)), ['field 3']);

  const text = (markup) => found(run({ ...page(markup), 'src/a.module.css': '.t { font-size: var(--base-type-size-px-16); }\n' },
    { missing: { ...MISSING_OFF, typography: { severity: 'error', inherit: 'ancestors' } } }));
  assert.deepEqual(text('<Tab className={s.t} body={<p>text</p>} />'), []);
  assert.deepEqual(text('<Tab body={<p>text</p>} />'), ['missing-typography 3']);
  assert.deepEqual(text('<p title={<b className={s.t}>text</b>} />'), [], 'the words in a prop are not the words of its owner');
});

test('an exemption is for its own element, not for the elements in its props', () => {
  const reason = 'data-ui-exempt="native picker"';
  const own = run(page(`<Tab ${reason} style={{ padding: "13px" }} body={${BAD_BUTTON}} />`), NO_MISSING);
  assert.deepEqual([found(own), own.report.exempt.map(({ rule }) => rule)], [['button 3'], ['spacing']]);
  const inside = run(page(`<Tab ${reason} body={<i style={{ padding: "13px" }} />} />`), NO_MISSING);
  assert.deepEqual([found(inside), inside.report.exempt], [['spacing 3'], []]);
  const button = run(page(`<Tab body={${BAD_BUTTON.replace('type', `${reason} type`)}} />`), NO_MISSING);
  assert.deepEqual([found(button), button.report.exempt.map(({ rule }) => rule)], [[], ['button']]);
});

test('a component whose name is an HTML word is not that HTML element', () => {
  const kit = { kit: { requireClass: [...CONFIG.kit.requireClass, { id: 'input', tag: 'input', types: ['text'], anyOf: 'kit-input' }] } };
  for (const own of ['<Button label="Go" />', '<Input type="text" />', '<Tab body={[<Button label="Go" />]} />']) {
    assert.deepEqual(found(run(page(own), kit)), [], own);
  }
  assert.deepEqual(found(run(page(`<Tab body={[${BAD_BUTTON}, <input type="text" />]} />`), { ...NO_MISSING, ...kit })), ['button 3', 'input 3']);
});

// ---------------------------------------------------------------- a component of the other platform

const component = (platform) => `caelos-design-system-catalog/components/${platform}`;

test('a component of the other platform is refused, however the file names it', () => {
  const phone = { ...NO_MISSING, platform: 'mobile' };
  for (const line of [
    (from) => `import { Button } from "${from}";`, (from) => `import type { ButtonProps } from '${from}';`, (from) => `export { Button } from "${from}";`,
    (from) => `const load = () => import("${from}");`, (from) => `import * as all from "${from}/index";`,
  ]) {
    const at = (platform, config) => found(run({ 'src/a.ts': `\n${line(component(platform))}\n` }, config));
    assert.deepEqual(at('desktop', phone), ['platform 2']);
    assert.deepEqual(at('mobile', phone), []);
    assert.deepEqual(at('mobile', { ...phone, platform: 'desktop' }), ['platform 2']);
    assert.deepEqual(at('desktop', NO_MISSING), [], 'an app that does not say its platform');
  }
  const { report } = run({ 'src/a.ts': `import { Button } from "${component('desktop')}";\n` }, phone);
  assert.match(report.findings[0].message, /components\/desktop: this app is mobile .*components\/mobile$/);
});

test('a platform that is not mobile or desktop is a bad config', () => {
  const root = makeTemp();
  writeFiles(root, { 'tokens.css': TOKENS, 'src/a.ts': 'export {};\n', 'ui.config.json': JSON.stringify({ ...CONFIG, platform: 'phone' }) });
  const proc = invoke(root, ['--config', path.join(root, 'ui.config.json'), '--json']);
  assert.equal(proc.status, 2);
  assert.match(proc.stderr, /platform is "phone", and it has to be "mobile" or "desktop"/);
});
