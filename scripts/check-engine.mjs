import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tests = path.join(root, 'tests');
const allEngineTests = readdirSync(tests, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /^engine-.*\.test\.mjs$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();

// CAELOS_CHECK_ENGINE_SKIP=<reason>: a caller that runs every engine test itself right after
// (the pre-commit hook's `node --test`), or a run whose engine code cannot change, skips this
// out loud instead of running the same tests twice.
// CAELOS_CHECK_ENGINE_ONLY=<file,...>: tests of this launcher's wiring run one small engine
// file instead of the whole engine suite.
const skip = process.env.CAELOS_CHECK_ENGINE_SKIP?.trim();
const only = process.env.CAELOS_CHECK_ENGINE_ONLY?.split(',').map((name) => name.trim()).filter(Boolean);

function selectedTests() {
  if (!only?.length) return allEngineTests;
  const missing = only.filter((name) => !allEngineTests.includes(name));
  if (missing.length) {
    console.error(`check:engine: CAELOS_CHECK_ENGINE_ONLY names ${missing.join(', ')}, which is not an engine test under ${tests}`);
    return null;
  }
  return only;
}

if (allEngineTests.length === 0) {
  console.error(`check:engine: no engine tests found under ${tests}`);
  process.exitCode = 1;
} else if (skip) {
  console.log(`check:engine: skipped (${skip})`);
} else {
  const engineTests = selectedTests();
  if (!engineTests) {
    process.exitCode = 1;
  } else {
    const result = spawnSync(process.execPath, ['--test', ...engineTests.map((name) => path.join(tests, name))], {
      cwd: root,
      stdio: 'inherit',
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
}
