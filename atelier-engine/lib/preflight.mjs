import path from 'node:path';

function inside(folder, candidate) {
  const relative = path.relative(path.resolve(folder), path.resolve(candidate));
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function problem(check, detail, fix) {
  return { check, problem: detail, fix };
}

export function modelStepsForEnvironment(steps, model) {
  if (typeof model === 'string' && model.startsWith('replay:')) return [];
  return steps.filter(({ kind }) => kind === 'model');
}

export function checkEnvironment({
  repositoryRoot, appRepository, jobsRoot, modelSteps, lockFile, runners,
}) {
  const problems = [];
  const repositories = [repositoryRoot, appRepository];

  for (const repository of repositories) {
    for (const [key, placeholder] of [['user.name', '<name>'], ['user.email', '<email>']]) {
      let value = '';
      try {
        value = runners.gitConfig(repository, key);
      } catch {
        // An unreadable value is not a resolved identity.
      }
      if (!String(value || '').trim()) {
        problems.push(problem(
          'Git identity',
          `${key} is not configured in ${repository}`,
          `git -C ${repository} config ${key} "${placeholder}"`,
        ));
      }
    }
  }

  for (const repository of repositories) {
    let hooksPath = '';
    try {
      hooksPath = String(runners.gitConfig(repository, 'core.hooksPath') || '').trim();
    } catch (error) {
      problems.push(problem(
        'Hook shims',
        `core.hooksPath could not be read in ${repository}: ${error.message}`,
        `run npx husky in ${repository}`,
      ));
      continue;
    }
    if (hooksPath && !path.isAbsolute(hooksPath)) {
      const shims = path.resolve(repository, hooksPath);
      if (!runners.exists(shims)) {
        problems.push(problem(
          'Hook shims',
          `relative core.hooksPath ${hooksPath} is missing in ${repository}`,
          `run npx husky in ${repository}`,
        ));
      }
    }
  }

  if (modelSteps.length > 0) {
    try {
      runners.assertCodexAvailable();
    } catch (error) {
      problems.push(problem('Model CLI', 'the model CLI is unavailable', error.message));
    }
  }

  const inferredHome = path.dirname(path.dirname(path.dirname(path.resolve(lockFile))));
  const home = path.resolve(runners.home ?? inferredHome);
  const vaultDirectory = ['NovaCaelum', 'Obs'].join('_');
  const vaultRoot = path.join(home, vaultDirectory);
  if (inside(vaultRoot, jobsRoot) && runners.exists(lockFile)) {
    problems.push(problem(
      'Vault flood lock',
      `vault flood lock is present at ${lockFile}`,
      'move the burst to quarantine and delete the lock',
    ));
  }

  for (const [name, checkUrl] of [['original', runners.checkOriginalUrl], ['rebuilt', runners.checkRebuiltUrl]]) {
    if (typeof checkUrl !== 'function') continue;
    const fix = `start the ${name} app server`;
    try {
      const result = checkUrl();
      if (result.status !== 200) {
        problems.push(problem(
          'Observe URL',
          `${name} URL ${result.url} answered HTTP ${result.status}`,
          fix,
        ));
      }
    } catch (error) {
      problems.push(problem(
        'Observe URL',
        `the ${name} URL could not be reached: ${error.message}`,
        fix,
      ));
    }
  }

  return problems;
}

export function formatEnvironmentProblems(problems) {
  return [
    'ae try environment preflight failed:',
    ...problems.map(({ check, problem: detail, fix }) => `- ${check}: ${detail}. Fix: ${fix}`),
  ].join('\n');
}

export function ensureHookShims({ mainRepository, worktree, runners }) {
  const hooksPath = String(runners.gitConfig(worktree, 'core.hooksPath') || '').trim();
  if (!hooksPath || path.isAbsolute(hooksPath)) return hooksPath;

  const source = path.resolve(mainRepository, hooksPath);
  const destination = path.resolve(worktree, hooksPath);
  if (!runners.exists(destination)) {
    try {
      runners.copyDirectory(source, destination);
    } catch (error) {
      throw new Error(
        `hook shims at ${destination} could not be restored from ${source}: ${error.message}; run npx husky in ${mainRepository}`,
      );
    }
  }
  if (!runners.exists(destination)) {
    throw new Error(
      `hook shims at ${destination} could not be restored from ${source}; run npx husky in ${mainRepository}`,
    );
  }
  return hooksPath;
}
