import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { giveOlderButton } from './helpers/older-button.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the older route still generates the shared Button component from its catalog record', (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), 'caelos-real-button-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(path.join(root, 'token_catalog'), path.join(folder, 'token_catalog'), { recursive: true });
  giveOlderButton(folder);
  const output = path.join(folder, 'generated');

  const result = spawnSync(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', path.join(folder, 'token_catalog'),
    '--templates', path.join(root, 'templates'),
    '--out', output,
  ], { cwd: root, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  const index = readFileSync(path.join(output, 'index.ts'), 'utf8');
  const componentCount = [...index.matchAll(/^export \{ .+ \} from ['"]\.\/.+['"];$/gmu)].length;
  assert.match(result.stdout, new RegExp(`Generated components: ${componentCount}\\b`, 'u'));
  const source = readFileSync(path.join(output, 'Button.tsx'), 'utf8');
  assert.match(source, /data-entry="controls\.shared\.button"/u);
  assert.doesNotMatch(source, /\.blur\(\)/u);
  assert.match(source, /onKeyDown\?\.\(event\)/u);
  assert.ok(readFileSync(path.join(output, 'Button.css'), 'utf8').length > 0);
});
