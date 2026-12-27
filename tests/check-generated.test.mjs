import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
// The commit hook names the folder of the commit's own index here. Each folder in these tests has an index of its own.
delete process.env.CAELOS_CATALOG_GIT_ROOT;
const checker = path.join(root, 'scripts', 'check-generated.mjs');
const builder = path.join(root, 'scripts', 'build-lock.mjs');
const lockFixture = path.join(root, 'tests/fixtures/build-lock/token_catalog');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function workspace(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'check-generated-owner-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(path.join(cwd, 'generated', 'components'), { recursive: true });
  mkdirSync(path.join(cwd, 'token_catalog'), { recursive: true });
  mkdirSync(path.join(cwd, 'templates'), { recursive: true });
  writeFileSync(path.join(cwd, 'templates', 'Button.fixture'), 'export const Button = "fresh";\n');
  writeFileSync(path.join(cwd, 'build.mjs'), `
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('generated/components', { recursive: true });
copyFileSync('templates/Button.fixture', 'generated/components/Button.tsx');
writeFileSync('generated/tokens.css', ':root {}\\n');
writeFileSync('generated/tailwind-theme.css', '@theme {}\\n');
writeFileSync('token_catalog/versions.lock.json', '{}\\n');
`);
  writeFileSync(path.join(cwd, 'package.json'), `${JSON.stringify({
    private: true,
    scripts: { 'build:all': 'node build.mjs', 'check:generated': `node ${JSON.stringify(checker)}` },
  }, null, 2)}\n`);
  const built = spawnSync('npm', ['run', 'build:all'], { cwd, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  git(cwd, ['init', '-q']);
  git(cwd, ['config', 'gc.auto', '0']);
  git(cwd, ['config', 'maintenance.auto', 'false']);
  git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture']);
  return cwd;
}

function check(cwd) {
  return spawnSync('npm', ['run', 'check:generated'], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function candidateWorkspace(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'check-generated-candidate-'));
  const catalog = path.join(cwd, 'token_catalog');
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(catalog, { recursive: true });
  cpSync(path.join(lockFixture, 'recipe.schema.json'), path.join(catalog, 'recipe.schema.json'));
  for (const file of readdirSync(lockFixture).filter((name) => name.endsWith('.fixture.json'))) {
    cpSync(path.join(lockFixture, file), path.join(catalog, file.replace('.fixture.json', '.tokens.json')));
  }
  const result = spawnSync(process.execPath, [
    builder,
    '--catalog', catalog,
    '--schema', path.join(catalog, 'recipe.schema.json'),
    '--out', path.join(catalog, 'versions.lock.json'),
  ], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return cwd;
}

test('a candidate lock that differs from the rebuild is refused, naming the entry', (t) => {
  const cwd = candidateWorkspace(t);
  const lockPath = path.join(cwd, 'token_catalog/versions.lock.json');
  const document = JSON.parse(readFileSync(lockPath, 'utf8'));
  document.entries['controls.shared.button'].fingerprint = 'f'.repeat(64);
  writeFileSync(lockPath, `${JSON.stringify(document, null, 2)}\n`);

  const result = spawnSync(process.execPath, [checker, '--candidate', cwd], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /controls\.shared\.button/u);
});

test('a committed generated component with no build owner is refused by file name', (t) => {
  const cwd = workspace(t);
  const extra = path.join(cwd, 'generated', 'components', 'Extra.tsx');
  writeFileSync(extra, 'export const Extra = true;\n');
  git(cwd, ['add', 'generated/components/Extra.tsx']);
  git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'hand-added output']);

  const result = check(cwd);
  assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /generated\/components\/Extra\.tsx/u);
  assert.match(`${result.stdout}\n${result.stderr}`, /owner|not produced/u);
});

test('token files created by the build remain owned without a hand-maintained owner list', (t) => {
  const cwd = workspace(t);
  const result = check(cwd);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('a committed component stale after a template change is refused by file name', (t) => {
  const cwd = workspace(t);
  writeFileSync(path.join(cwd, 'templates', 'Button.fixture'), 'export const Button = "changed";\n');
  git(cwd, ['add', 'templates/Button.fixture']);
  git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'template changed without regeneration']);

  const result = check(cwd);
  assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /generated\/components\/Button\.tsx/u);
  assert.match(`${result.stdout}\n${result.stderr}`, /differs/u);
  assert.equal(readFileSync(path.join(cwd, 'generated', 'components', 'Button.tsx'), 'utf8'),
    'export const Button = "changed";\n');
});

test('a number changed by hand in a file that the card writer made is refused by file name, and so is a file it did not make', (t) => {
  const cwd = workspace(t);
  const commit = (message) => {
    git(cwd, ['add', '.']);
    git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message]);
  };
  writeFileSync(path.join(cwd, 'build.mjs'), `
import { mkdirSync, writeFileSync } from 'node:fs';
import { write } from ${JSON.stringify(pathToFileURL(path.join(root, 'tests/helpers/written-cards.mjs')).href)};
const folder = 'generated/components/desktop/';
mkdirSync(folder, { recursive: true });
for (const [name, text] of Object.entries(write('button').files)) writeFileSync(folder + name, text);
writeFileSync('generated/components/Button.tsx', 'export const Button = "fresh";\\n');
`);
  rmSync(path.join(cwd, 'generated'), { recursive: true });
  const built = spawnSync('npm', ['run', 'build:all'], { cwd, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  commit('the card writer builds');
  const clean = check(cwd);
  assert.equal(clean.status, 0, `${clean.stdout}\n${clean.stderr}`);

  const file = path.join(cwd, 'generated/components/desktop/Button.css');
  const text = readFileSync(file, 'utf8');
  const changed = text.replace(/(calc\(var\(--[\w-]+\) \* )100%/, (_, before) => `${before}90%`);
  assert.notEqual(changed, text);
  writeFileSync(file, changed);
  writeFileSync(path.join(cwd, 'generated/components/desktop/Extra.css'), text);
  commit('one number by hand, and one file by hand');
  const result = check(cwd);
  assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /built output differs from staged file: generated\/components\/desktop\/Button\.css\n {2}The build writes this file, so a change by hand is lost\. Change its recipe card or token/u);
  assert.match(result.stderr, /has no build owner: generated\/components\/desktop\/Extra\.css\n {2}No build writes this file/u);
});

// The candidate comparison: main's builder makes the card components again from the candidate's cards, as data.
const desktop = 'generated/components/desktop';
const compared = /check:generated: \d+ built files match what main builds from the candidate's cards and catalog/u;
const builderDiffers = /builder files differ from main's/u;
const nextStep = /[Rr]ecipe card[\s\S]*npm run build:all[\s\S]*commit the result/u;

function repositoryCopy(t) {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'check-generated-cards-test-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const entry of ['scripts', 'atelier-engine', 'src', 'token_catalog', 'recipes', 'generated', 'templates',
    'assets', 'tests/behavior', 'style-dictionary.config.mjs', 'package.json', 'package-lock.json', '.npmrc', '.github']) {
    cpSync(path.join(root, entry), path.join(cwd, entry), { recursive: true });
  }
  return cwd;
}

function checkCandidate(candidate, trusted = root) {
  return spawnSync(process.execPath, [path.join(trusted, 'scripts/check-generated.mjs'), '--candidate', candidate],
    { cwd: trusted, encoding: 'utf8' });
}

function edit(cwd, file, change) {
  const full = path.join(cwd, file);
  const text = readFileSync(full, 'utf8');
  const changed = change(text);
  assert.notEqual(changed, text, `the edit of ${file} changed nothing`);
  writeFileSync(full, changed);
}

function assertRefused(result, problem, file) {
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 1, output);
  assert.ok(result.stderr.includes(`check:generated: ${problem}: ${file}\n`), output);
  assert.match(result.stderr, nextStep);
  assert.doesNotMatch(output, builderDiffers);
}

function assertCompared(result) {
  const output = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, output);
  assert.match(result.stdout, compared);
  assert.doesNotMatch(output, builderDiffers);
}

// The files of the checkout `here` that Node loads while `run` runs, in every process that it starts.
function loadedBy(t, here, run) {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'check-generated-loads-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const log = path.join(folder, 'loads');
  const hook = path.join(folder, 'hook.mjs');
  writeFileSync(hook, `import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
registerHooks({ load(url, context, next) { appendFileSync(${JSON.stringify(log)}, url + '\\n'); return next(url, context); } });
`);
  const result = run({ cwd: here, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` } }, folder);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return [...new Set(readFileSync(log, 'utf8').split('\n').filter((url) => url.startsWith('file:'))
    .map((url) => path.relative(here, fileURLToPath(url)).split(path.sep).join('/'))
    .filter((file) => !file.startsWith('..') && !file.includes('node_modules')))].sort();
}

test('the list of builder files is what Node loads from this repo when the builder runs', async (t) => {
  const { builderFiles } = await import('../scripts/builder-files.mjs');
  const here = realpathSync(root);
  assert.deepEqual(builderFiles(here), loadedBy(t, here, (options, folder) => spawnSync(process.execPath,
    [path.join(here, 'scripts/generate-components.mjs'), '--out', path.join(folder, 'out')], options)));
});

test('a correct candidate is compared and passes', (t) => {
  assertCompared(checkCandidate(repositoryCopy(t)));
});

test('on a push to main the candidate is main itself, so the comparison runs', () => {
  assertCompared(checkCandidate(root));
});

for (const file of ['Button.tsx', 'Button.css']) {
  test(`a ${path.extname(file)} component file that was edited by hand is refused`, (t) => {
    const cwd = repositoryCopy(t);
    appendFileSync(path.join(cwd, desktop, file), '/* by hand */\n');
    assertRefused(checkCandidate(cwd), 'component file differs from what its card builds', `${desktop}/${file}`);
  });
}

test('a deleted component file is refused', (t) => {
  const cwd = repositoryCopy(t);
  rmSync(path.join(cwd, desktop, 'Button.css'));
  assertRefused(checkCandidate(cwd), 'component file is missing', `${desktop}/Button.css`);
});

test('a component file that no card makes is refused', (t) => {
  const cwd = repositoryCopy(t);
  writeFileSync(path.join(cwd, 'generated/components/mobile/Extra.tsx'), 'export const Extra = true;\n');
  assertRefused(checkCandidate(cwd), 'component file has no card', 'generated/components/mobile/Extra.tsx');
});

test('component files left behind with no recipes folder are refused', (t) => {
  const cwd = repositoryCopy(t);
  rmSync(path.join(cwd, 'recipes'), { recursive: true });
  const result = checkCandidate(cwd);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.ok(result.stderr.includes(`${desktop}/Button.tsx`), result.stderr);
});

test('a card changed without a new build is refused', (t) => {
  const cwd = repositoryCopy(t);
  edit(cwd, 'recipes/controls.shared.button-answer.yaml', (text) => text.replace('{base.space.px-15}', '{base.space.px-16}'));
  assertRefused(checkCandidate(cwd), 'component file differs from what its card builds', `${desktop}/ButtonAnswer.css`);
});

test('a candidate with a changed builder is not compared, and the line names the files', (t) => {
  const cwd = repositoryCopy(t);
  appendFileSync(path.join(cwd, 'atelier-engine/lib/card-css.mjs'), '// changed\n');
  writeFileSync(path.join(cwd, 'templates/extra.mjs'), '// new\n');
  appendFileSync(path.join(cwd, desktop, 'Button.css'), '/* by hand */\n');
  const result = checkCandidate(cwd);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.ok(result.stdout.includes("check:generated: builder files differ from main's: atelier-engine/lib/card-css.mjs, "
    + 'templates/extra.mjs; generated/components/ is checked on main after the merge\n'), result.stdout);
});

test('after that merge, main has the changed builder and compares the files', (t) => {
  const cwd = repositoryCopy(t);
  appendFileSync(path.join(cwd, 'atelier-engine/lib/card-css.mjs'), '// changed\n');
  symlinkSync(modules, path.join(cwd, 'node_modules'));
  assertCompared(checkCandidate(cwd, cwd));
  appendFileSync(path.join(cwd, desktop, 'Button.css'), '/* by hand */\n');
  assertRefused(checkCandidate(cwd, cwd), 'component file differs from what its card builds', `${desktop}/Button.css`);
});

// The other side of that: `unit` judges those component files, so what `unit` runs may not change with the builder.
const modules = path.dirname(path.dirname(createRequire(import.meta.url).resolve('esbuild/package.json')));
const changeBuilder = (cwd) => appendFileSync(path.join(cwd, 'atelier-engine/lib/card-css.mjs'), '// changed\n');
const changeScripts = (cwd, change) => edit(cwd, 'package.json', (text) => {
  const data = JSON.parse(text);
  change(data.scripts);
  return `${JSON.stringify(data, null, 2)}\n`;
});
const plantFile = (cwd, file, text = '\n') => {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), text);
};

test('the builder and the check files together are what Node loads when unit runs its check', async (t) => {
  const { builderFiles, checkFiles } = await import('../scripts/builder-files.mjs');
  const cwd = repositoryCopy(t);
  symlinkSync(modules, path.join(cwd, 'node_modules'));
  writeFileSync(path.join(cwd, '.gitignore'), 'node_modules\n');
  git(cwd, ['init', '-q']);
  git(cwd, ['add', '.']);
  const loaded = loadedBy(t, cwd, (options) => spawnSync('npm', ['run', 'check:generated'], { ...options, maxBuffer: 16 * 1024 * 1024 }));
  assert.deepEqual([...builderFiles(root), ...checkFiles(root).files].sort(), loaded);
});

for (const [name, change] of Object.entries({
  'scripts/check-generated.mjs': (cwd) => writeFileSync(path.join(cwd, 'scripts/check-generated.mjs'), 'process.exit(0);\n'),
  'scripts/builder-files.mjs': (cwd) => rmSync(path.join(cwd, 'scripts/builder-files.mjs')),
  'scripts/build-lock.mjs': (cwd) => appendFileSync(path.join(cwd, 'scripts/build-lock.mjs'), '// changed\n'),
  // These two are not imported by the check. The build runs them, and they can write any file.
  'scripts/generate-main-chat-icon.mjs': (cwd) => appendFileSync(path.join(cwd, 'scripts/generate-main-chat-icon.mjs'), '// changed\n'),
  'scripts/design-system-enforcer-gate/lib/tokens.mjs': (cwd) => appendFileSync(path.join(cwd, 'scripts/design-system-enforcer-gate/lib/tokens.mjs'), '// changed\n'),
  '.github/workflows/unit.yml': (cwd) => edit(cwd, '.github/workflows/unit.yml', (text) => text.replace('      - run: npm run check:generated\n', '')),
  'package.json "check:generated"': (cwd) => changeScripts(cwd, (scripts) => { scripts['check:generated'] = 'node --version'; }),
  'package.json "build:all"': (cwd) => changeScripts(cwd, (scripts) => { scripts['build:all'] += ' && node scripts/more.mjs'; }),
  'package.json "build:lock"': (cwd) => changeScripts(cwd, (scripts) => { scripts['build:lock'] = 'node scripts/more.mjs'; }),
  'package.json "postbuild:all"': (cwd) => changeScripts(cwd, (scripts) => { scripts['postbuild:all'] = 'node scripts/more.mjs'; }),
  '.npmrc': (cwd) => appendFileSync(path.join(cwd, '.npmrc'), 'script-shell=./shell.sh\n'),
  'package-lock.json': (cwd) => appendFileSync(path.join(cwd, 'package-lock.json'), '\n'),
  'npm-shrinkwrap.json': (cwd) => plantFile(cwd, 'npm-shrinkwrap.json', '{}\n'),
  'atelier-engine/node_modules': (cwd) => plantFile(cwd, 'atelier-engine/node_modules/yaml/index.js'),
})) {
  test(`a changed builder with a changed check is refused, and the message names both sides and the next step: ${name}`, (t) => {
    const cwd = repositoryCopy(t);
    changeBuilder(cwd);
    change(cwd);
    const result = checkCandidate(cwd);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.ok(result.stderr.includes(`\n  builder: atelier-engine/lib/card-css.mjs\n  check: ${name}\n`), result.stderr);
    assert.match(result.stderr, /Split it into two pull requests, the check first/u);
    assert.match(result.stderr, /bring the branch up to date with main/u);
  });
}

test('every script that build:all calls is compared, each one by its own line', async () => {
  const { checkFiles } = await import('../scripts/builder-files.mjs');
  assert.deepEqual(checkFiles(root).scripts, ['check:generated', 'build:all', 'build:tokens', 'build:slots', 'build:components', 'build:icons', 'build:lock']);
});

test('a build line that the check cannot read is refused, and never left out', async (t) => {
  const { checkFiles } = await import('../scripts/builder-files.mjs');
  const cwd = repositoryCopy(t);
  changeScripts(cwd, (scripts) => { scripts['build:icons'] = 'sh scripts/icons.sh'; });
  assert.throws(() => checkFiles(cwd), /package\.json "build:icons": .*sh scripts\/icons\.sh/u);
});

test('a changed builder with another script in package.json passes: unit does not run that script', (t) => {
  const cwd = repositoryCopy(t);
  changeBuilder(cwd);
  changeScripts(cwd, (scripts) => { scripts['build:more'] = 'node scripts/more.mjs'; });
  const result = checkCandidate(cwd);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, builderDiffers);
});

test("a changed check alone passes, and main's builder still judges the component files", (t) => {
  const cwd = repositoryCopy(t);
  writeFileSync(path.join(cwd, 'scripts/check-generated.mjs'), 'process.exit(0);\n');
  changeScripts(cwd, (scripts) => { scripts['build:lock'] = 'node scripts/more.mjs'; });
  assertCompared(checkCandidate(cwd));
  appendFileSync(path.join(cwd, desktop, 'Button.css'), '/* by hand */\n');
  assertRefused(checkCandidate(cwd), 'component file differs from what its card builds', `${desktop}/Button.css`);
});

// The files that a card does not make: the tokens, the index of the components, the slots and the icon.
const otherFiles = readdirSync(path.join(root, 'generated'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .filter((file) => !/^generated\/components\/(?:desktop|mobile)\//u.test(file));
const disarmCheck = (cwd) => writeFileSync(path.join(cwd, 'scripts/check-generated.mjs'), 'process.exit(0);\n');
const build = (cwd) => {
  symlinkSync(modules, path.join(cwd, 'node_modules'));
  const result = spawnSync('npm', ['run', 'build:all'], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
};

for (const file of otherFiles) {
  test(`a hand edit is refused, also when the check of unit is disarmed: ${file}`, (t) => {
    const cwd = repositoryCopy(t);
    disarmCheck(cwd);
    appendFileSync(path.join(cwd, file), '\n');
    const result = checkCandidate(cwd);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.ok(result.stderr.includes(`check:generated: built file differs from what main builds: ${file}\n`), result.stderr);
    assert.match(result.stderr, /Undo the edit\. To change this file, change the catalog or the card that it comes from, run npm run build:all, and commit the result\./u);
  });
}

test('a built file that is missing, and one that no build writes, are refused with the next step', (t) => {
  const cwd = repositoryCopy(t);
  rmSync(path.join(cwd, 'generated/tokens.css'));
  plantFile(cwd, 'generated/slots/extra.css');
  plantFile(cwd, 'generated/more/extra.css');
  const { status, stderr } = checkCandidate(cwd);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /built file is missing: generated\/tokens\.css\n {2}Run npm run build:all, and commit the result\./u);
  for (const file of ['slots', 'more']) assert.match(stderr, new RegExp(`no build writes this file: generated/${file}/extra\\.css\\n {2}Take it out\\. `, 'u'));
});

test('an honest change of a catalog value passes with its rebuilt files, also together with a change of the check', (t) => {
  const cwd = repositoryCopy(t);
  const before = readFileSync(path.join(cwd, 'generated/tokens.css'), 'utf8');
  edit(cwd, 'token_catalog/00-foundations.tokens.json', (text) => {
    const data = JSON.parse(text);
    data.base.space['px-15'].$value.value = 17;
    return `${JSON.stringify(data, null, 2)}\n`;
  });
  // Without a new build, main names the file that is behind.
  assert.match(checkCandidate(cwd).stderr, /differs/u);
  build(cwd);
  assert.notEqual(readFileSync(path.join(cwd, 'generated/tokens.css'), 'utf8'), before);
  assertCompared(checkCandidate(cwd));
  appendFileSync(path.join(cwd, 'scripts/check-generated.mjs'), '// changed\n');
  assertCompared(checkCandidate(cwd));
});

test('a changed builder leaves only its own files to unit; main still builds the others', (t) => {
  const cwd = repositoryCopy(t);
  appendFileSync(path.join(cwd, 'scripts/generate-slot-paint.mjs'), '// changed\n');
  appendFileSync(path.join(cwd, 'generated/slots/README.md'), 'by the changed builder\n');
  const passes = checkCandidate(cwd);
  assert.equal(passes.status, 0, `${passes.stdout}\n${passes.stderr}`);
  assert.match(passes.stdout, /builder files differ from main's: scripts\/generate-slot-paint\.mjs; generated\/slots\/ is checked on main after the merge\n/u);
  appendFileSync(path.join(cwd, 'generated/tokens.css'), '\n');
  assert.match(checkCandidate(cwd).stderr, /built file differs from what main builds: generated\/tokens\.css/u);

  const components = repositoryCopy(t);
  changeBuilder(components);
  appendFileSync(path.join(components, 'generated/tokens.css'), '\n');
  assert.match(checkCandidate(components).stderr, /built file differs from what main builds: generated\/tokens\.css/u);
});

test('a changed builder of the slots with a changed check is refused, and the message names both sides', (t) => {
  const cwd = repositoryCopy(t);
  appendFileSync(path.join(cwd, 'scripts/generate-slot-paint.mjs'), '// changed\n');
  disarmCheck(cwd);
  const { status, stderr } = checkCandidate(cwd);
  assert.equal(status, 1, stderr);
  assert.ok(stderr.includes('the builder of generated/slots/ and the check of its files both differ from main\'s:\n'
    + '  builder: scripts/generate-slot-paint.mjs\n  check: scripts/check-generated.mjs\n'), stderr);
});

test('a new version of a package, or a new program in build:all, that changes a built file has a way out in the message', (t) => {
  const cwd = repositoryCopy(t);
  appendFileSync(path.join(cwd, 'generated/tokens.css'), '\n');
  assert.doesNotMatch(checkCandidate(cwd).stderr, /ask Daniel/u);
  appendFileSync(path.join(cwd, 'package-lock.json'), '\n');
  changeScripts(cwd, (scripts) => { scripts['build:all'] += ' && node scripts/more.mjs'; });
  assert.ok(checkCandidate(cwd).stderr.endsWith('  This pull request also changes package-lock.json, package.json "build:all". When that is what changed a built file, '
    + 'main cannot build the file: ask Daniel to look at the change and to merge it.\n'));
});

test('a program that build:all runs and main cannot start on a candidate stops the check', (t) => {
  const cwd = repositoryCopy(t);
  symlinkSync(modules, path.join(cwd, 'node_modules'));
  plantFile(cwd, 'scripts/more.mjs');
  changeScripts(cwd, (scripts) => { scripts['build:all'] += ' && node scripts/more.mjs'; });
  const { status, stderr } = checkCandidate(cwd, cwd);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /build:all runs scripts\/more\.mjs, and scripts\/check-generated\.mjs does not say how to run it on a candidate\. Add it to BUILDS/u);
});

test('a name or a path in the catalog of a candidate cannot make main write outside its temporary folder', (t) => {
  const cwd = repositoryCopy(t);
  const target = path.join(path.dirname(cwd), `${path.basename(cwd)}-escaped`);
  t.after(() => { for (const end of ['.tsx', '.css']) rmSync(`${target}${end}`, { force: true }); });
  // The icon program takes the path of its output from the catalog.
  edit(cwd, 'token_catalog/01-primitives.tokens.json', (text) => {
    const data = JSON.parse(text);
    const entry = data.primitives.shared.icon.$extensions['app.caelos'].glossary.conversation.find(({ glyph }) => glyph === 'MainChat');
    entry.runtimeSource = `../${path.basename(target)}.tsx`;
    return `${JSON.stringify(data, null, 2)}\n`;
  });
  symlinkSync(modules, path.join(cwd, 'node_modules'));
  assert.equal(spawnSync('npm', ['run', 'build:lock'], { cwd }).status, 0);
  const { status, stderr } = checkCandidate(cwd);
  assert.equal(status, 1, stderr);
  assert.match(stderr, /main's scripts\/generate-main-chat-icon\.mjs cannot build its files from this candidate/u);
  assert.equal(existsSync(`${target}.tsx`), false);
});

test('a generated folder that is a link is refused: nothing in it would be compared', (t) => {
  const cwd = repositoryCopy(t);
  changeBuilder(cwd);
  renameSync(path.join(cwd, 'generated'), path.join(cwd, 'built'));
  symlinkSync('built', path.join(cwd, 'generated'));
  const result = checkCandidate(cwd);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /check:generated: generated is not a folder/u);
});

test('a candidate with no recipes folder and no component files is compared too: a branch from an old commit can look like that', (t) => {
  const cwd = repositoryCopy(t);
  rmSync(path.join(cwd, 'recipes'), { recursive: true });
  for (const platform of ['desktop', 'mobile']) rmSync(path.join(cwd, 'generated/components', platform), { recursive: true });
  writeFileSync(path.join(cwd, 'generated/components/index.ts'), "export * from './by-hand';\n");
  const result = checkCandidate(cwd);
  assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /built file differs from what main builds: generated\/components\/index\.ts/u);
});

test('no file of the candidate runs, with the builder compared or not', (t) => {
  const cwd = repositoryCopy(t);
  const mark = path.join(cwd, 'ran');
  const payload = `\nimport('node:fs').then((fs) => fs.writeFileSync(${JSON.stringify(mark)}, 'ran'));\n`;
  const plant = (file) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    appendFileSync(path.join(cwd, file), payload);
  };

  writeFileSync(path.join(cwd, 'probe.mjs'), payload);
  assert.equal(spawnSync(process.execPath, [path.join(cwd, 'probe.mjs')]).status, 0);
  assert.ok(existsSync(mark), 'the payload leaves a mark when it runs');
  rmSync(mark);

  // Files that the builder reads as data, or never opens: the comparison runs.
  for (const file of ['src/behavior/overlays.shared.alert.ts', 'tests/behavior/controls.shared.button.check.mjs',
    'openeasel/Planted.mjs']) plant(file);
  assertCompared(checkCandidate(cwd));
  assert.equal(existsSync(mark), false);

  // Files of the builder itself, and templates/: the comparison is left to main, and they stay data.
  for (const file of ['scripts/generate-components.mjs', 'atelier-engine/lib/card-writer.mjs', 'templates/button.mjs',
    'templates/planted.mjs', 'style-dictionary.config.mjs']) plant(file);
  const result = checkCandidate(cwd);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, builderDiffers);
  assert.equal(existsSync(mark), false);

  // Files that unit runs to check the built files: refused, and they stay data too.
  for (const file of ['scripts/check-generated.mjs', 'scripts/builder-files.mjs', 'scripts/generate-main-chat-icon.mjs',
    'node_modules/esbuild/index.js', 'scripts/node_modules/esbuild/index.js']) plant(file);
  changeScripts(cwd, (scripts) => { scripts['precheck:generated'] = 'node probe.mjs'; scripts['build:all'] = 'node probe.mjs'; });
  assert.equal(checkCandidate(cwd).status, 1);
  assert.equal(existsSync(mark), false);
});
