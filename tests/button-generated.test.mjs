import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the real catalog generates the shared Button component', (t) => {
  const output = mkdtempSync(path.join(tmpdir(), 'caelos-real-button-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', path.join(root, 'token_catalog'),
    '--templates', path.join(root, 'templates'),
    '--out', output,
  ], { cwd: root, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  const index = ['index.ts','shared.ts'].map(file => readFileSync(path.join(output, file), 'utf8')).join('\n');
  // Named member exports belong to their component's module.
  const componentCount = new Set([...index.matchAll(/^export \{ .+ \} from ['"]\.\/([^'"]+)['"];$/gmu)]
    .map(([, module]) => module)).size;
  assert.match(index, /export \{ AlertMembers \} from '\.\/Alert'/u);
  assert.match(index, /export \{ FlowNavigationMembers \} from '\.\/FlowNavigation'/u);
  assert.match(result.stdout, new RegExp(`Generated components: ${componentCount}\\b`, 'u'));
  const source = readFileSync(path.join(output, 'Button.tsx'), 'utf8');
  assert.match(source, /data-entry="controls\.shared\.button"/u);
  assert.doesNotMatch(source, /\.blur\(\)/u);
  assert.match(source, /onKeyDown\?\.\(event\)/u);
  assert.ok(readFileSync(path.join(output, 'Button.css'), 'utf8').length > 0);
});
