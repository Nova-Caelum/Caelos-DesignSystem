import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  checkEnvironment, ensureHookShims, formatEnvironmentProblems, modelStepsForEnvironment,
} from '../atelier-engine/lib/preflight.mjs';

const home = path.join(path.sep, 'home', 'test');
const designSystem = path.join(home, 'code', 'design-system');
const app = path.join(home, 'code', 'app');
const jobsRoot = path.join(home, 'jobs');
const lockFile = path.join(home, '.caelos-local', 'vault-guard', 'vault-flood.lock');

function passingRunners(overrides = {}) {
  const values = new Map([
    [`${designSystem}:user.name`, 'Test User'],
    [`${designSystem}:user.email`, 'test@example.invalid'],
    [`${designSystem}:core.hooksPath`, '.husky/_'],
    [`${app}:user.name`, 'Test User'],
    [`${app}:user.email`, 'test@example.invalid'],
    [`${app}:core.hooksPath`, '.husky/_'],
  ]);
  return {
    home,
    gitConfig(repository, key) {
      return values.get(`${repository}:${key}`) ?? '';
    },
    exists(file) {
      return file === path.join(designSystem, '.husky', '_')
        || file === path.join(app, '.husky', '_');
    },
    assertCodexAvailable() {},
    checkOriginalUrl: undefined,
    ...overrides,
  };
}

function check(overrides = {}) {
  return checkEnvironment({
    repositoryRoot: designSystem,
    appRepository: app,
    jobsRoot,
    modelSteps: [{ step: 'match', kind: 'model' }],
    lockFile,
    runners: passingRunners(),
    ...overrides,
  });
}

test('checkEnvironment returns every Git identity and vault lock problem with its fix', () => {
  const runners = passingRunners({
    gitConfig(repository, key) {
      if (repository === designSystem && key === 'user.name') return '';
      return passingRunners().gitConfig(repository, key);
    },
    exists(file) {
      return file === lockFile || passingRunners().exists(file);
    },
  });

  const problems = check({
    jobsRoot: path.join(home, 'NovaCaelum_Obs', 'AgentSecretBase', 'workspace', 'job'),
    runners,
  });
  assert.deepEqual(problems, [
    {
      check: 'Git identity',
      problem: `user.name is not configured in ${designSystem}`,
      fix: `git -C ${designSystem} config user.name "<name>"`,
    },
    {
      check: 'Vault flood lock',
      problem: `vault flood lock is present at ${lockFile}`,
      fix: 'move the burst to quarantine and delete the lock',
    },
  ]);
  const message = formatEnvironmentProblems(problems);
  assert.match(message, /- Git identity: .*user\.name.*\. Fix: git -C .* config user\.name "<name>"/u);
  assert.match(message, /- Vault flood lock: .*\. Fix: move the burst to quarantine and delete the lock/u);
  assert.equal(message.split('\n').filter((line) => line.startsWith('- ')).length, 2);
});
test('checkEnvironment checks identities and relative hook shims in both repositories', () => {
  const runners = passingRunners({
    gitConfig(repository, key) {
      if (repository === app && key === 'user.email') return '';
      return passingRunners().gitConfig(repository, key);
    },
    exists(file) {
      if (file === path.join(designSystem, '.husky', '_')) return false;
      return passingRunners().exists(file);
    },
  });
  assert.deepEqual(check({ runners }), [
    {
      check: 'Git identity',
      problem: `user.email is not configured in ${app}`,
      fix: `git -C ${app} config user.email "<email>"`,
    },
    {
      check: 'Hook shims',
      problem: `relative core.hooksPath .husky/_ is missing in ${designSystem}`,
      fix: `run npx husky in ${designSystem}`,
    },
  ]);
});

test('checkEnvironment reports the adapter message when a model CLI check fails', () => {
  const problems = check({
    runners: passingRunners({
      assertCodexAvailable() {
        throw new Error('Codex harness command codex was not found');
      },
    }),
  });
  assert.deepEqual(problems, [{
    check: 'Model CLI',
    problem: 'the model CLI is unavailable',
    fix: 'Codex harness command codex was not found',
  }]);
});

test('a literal replay: model skips Codex availability', () => {
  let calls = 0;
  const modelSteps = modelStepsForEnvironment(
    [{ step: 'match', kind: 'model' }, { step: 'land', kind: 'script' }],
    'replay:run-5',
  );
  const problems = check({
    modelSteps,
    runners: passingRunners({ assertCodexAvailable() { calls += 1; } }),
  });
  assert.deepEqual(modelSteps, []);
  assert.equal(calls, 0);
  assert.deepEqual(problems, []);
});

test('checkEnvironment requires a fresh screen original URL to answer HTTP 200', () => {
  const failed = check({
    runners: passingRunners({
      checkOriginalUrl() { return { url: 'http://127.0.0.1:3045', status: 503 }; },
    }),
  });
  assert.deepEqual(failed, [{
    check: 'Observe URL',
    problem: 'original URL http://127.0.0.1:3045 answered HTTP 503',
    fix: 'start the original app server',
  }]);

  const passed = check({
    runners: passingRunners({
      checkOriginalUrl() { return { url: 'http://127.0.0.1:3045', status: 200 }; },
    }),
  });
  assert.deepEqual(passed, []);
});

test('ensureHookShims copies a missing relative hook directory and verifies the result', () => {
  const source = path.join(designSystem, '.husky', '_');
  const destination = path.join('/run/design-system', '.husky', '_');
  const present = new Set([source]);
  const copies = [];
  const runners = {
    gitConfig() { return '.husky/_'; },
    exists(file) { return present.has(file); },
    copyDirectory(from, to) {
      copies.push({ from, to });
      present.add(to);
    },
  };
  assert.equal(ensureHookShims({
    mainRepository: designSystem, worktree: '/run/design-system', runners,
  }), '.husky/_');
  assert.deepEqual(copies, [{ from: source, to: destination }]);
});

test('resume hook restoration refuses when a relative hook directory cannot be restored', () => {
  assert.throws(() => ensureHookShims({
    mainRepository: designSystem,
    worktree: '/run/design-system',
    runners: {
      gitConfig() { return '.husky/_'; },
      exists(file) { return file === path.join(designSystem, '.husky', '_'); },
      copyDirectory() {},
    },
  }), /hook shims.*could not be restored.*run npx husky/iu);
});
