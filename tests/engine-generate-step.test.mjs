import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildOlderButton } from './helpers/older-button.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const fixtures = path.join(repository, 'tests', 'fixtures', 'generate-step');

function run(command, args, cwd, env = process.env) {
  return spawnSync(command, args, {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function requireSuccess(result, label) {
  assert.equal(result.status, 0, `${label} failed:\n${result.stdout}${result.stderr}`);
}

function catalogSnapshot(repo) {
  const directory = path.join(repo, 'token_catalog');
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => /^0[0-5]-.*\.tokens\.json$/u.test(name))
      .sort()
      .map((name) => [name, readFileSync(path.join(directory, name), 'utf8')]),
  );
}

function exportedComponents(repo) {
  const directory = path.join(repo, 'generated', 'components');
  const index = readFileSync(path.join(directory, 'index.ts'), 'utf8');
  const exportPattern = /^export \{ ([A-Za-z_$][\w$]*) \} from ['"]\.\/([^'"]+)['"];$/gmu;
  return [...index.matchAll(exportPattern)].map(([, component, moduleName]) => {
    const source = readFileSync(path.join(directory, `${moduleName}.tsx`), 'utf8');
    const entries = [...source.matchAll(/data-entry=["']([^"']+)["']/gu)]
      .map((match) => match[1]);
    assert.equal(new Set(entries).size, 1, `${component} must identify one catalog entry`);
    return { entry: entries[0], component };
  });
}

function createWork(t, integrateFixture, prepare) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'engine-generate-step-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const clone = path.join(temporary, 'repo');
  const job = path.join(temporary, 'job');
  cpSync(repository, clone, {
    recursive: true,
    filter: (source) => !['node_modules', '.git'].includes(path.basename(source)),
  });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'generate-step-test', GIT_AUTHOR_EMAIL: 'generate-step-test@example.invalid', GIT_COMMITTER_NAME: 'generate-step-test', GIT_COMMITTER_EMAIL: 'generate-step-test@example.invalid' };
  for (const key of Object.keys(gitEnv)) {
    if (key.startsWith('GIT_') && !key.startsWith('GIT_AUTHOR_') && !key.startsWith('GIT_COMMITTER_')) delete gitEnv[key];
  }
  requireSuccess(run('git', ['init', '--quiet'], clone, gitEnv), 'git init');
  // No detached auto-gc writing into .git while the test deletes the folder.
  requireSuccess(run('git', ['config', 'gc.auto', '0'], clone, gitEnv), 'git gc.auto');
  requireSuccess(run('git', ['config', 'maintenance.auto', 'false'], clone, gitEnv), 'git maintenance.auto');
  requireSuccess(run('git', ['config', 'user.name', 'generate-step-test'], clone, gitEnv), 'git config user.name');
  requireSuccess(run('git', ['config', 'user.email', 'generate-step-test@example.invalid'], clone, gitEnv), 'git config user.email');
  requireSuccess(run('git', ['add', '--all'], clone, gitEnv), 'git add');
  requireSuccess(run('git', ['commit', '--quiet', '--no-verify', '-m', 'generate-step fixture'], clone, gitEnv), 'git commit');
  const modules = [path.join(repository, 'node_modules'), process.env.NODE_PATH]
    .find((folder) => folder && existsSync(folder));
  assert.ok(modules, 'no node_modules found next to the repository or in NODE_PATH');
  symlinkSync(modules, path.join(clone, 'node_modules'), 'dir');
  mkdirSync(job);
  copyFileSync(path.join(fixtures, 'job.json'), path.join(job, 'job.json'));
  copyFileSync(path.join(fixtures, integrateFixture), path.join(job, 'integrate.json'));
  copyFileSync(path.join(fixtures, 'match.json'), path.join(job, 'match.json'));
  copyFileSync(path.join(fixtures, 'kind-decisions.json'), path.join(job, 'kind-decisions.json'));
  prepare?.({ clone, job });
  return { clone, job };
}

function runGenerate({ clone, job }) {
  return run(process.execPath, [path.join(clone, 'atelier-engine', 'steps', 'generate.mjs'), 'generate', '--job', job], clone);
}

function writeJobJson(job, name, value) {
  writeFileSync(path.join(job, name), `${JSON.stringify(value, null, 2)}\n`);
}

function withOlderButton({ clone }) {
  buildOlderButton(clone);
  requireSuccess(run('git', ['add', '--all'], clone), 'stage the older Button');
  requireSuccess(run('git', ['commit', '--quiet', '-m', 'older Button'], clone), 'commit the older Button');
}

function installEmptyComponentFixture({ clone }) {
  copyFileSync(
    path.join(fixtures, 'empty-component-template.mjs'),
    path.join(clone, 'templates', 'button.mjs'),
  );
  requireSuccess(run('git', ['add', '--all'], clone), 'stage empty-component fixture');
  requireSuccess(
    run('git', ['commit', '--quiet', '-m', 'empty component fixture'], clone),
    'commit empty-component fixture',
  );
}

function removeButtonKind(clone) {
  const catalogFile = path.join(clone, 'token_catalog', '02-controls.tokens.json');
  const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
  delete catalog.controls.shared.button.$extensions['app.caelos'].kind;
  writeFileSync(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
}

function baselineButtonWithoutKind(clone) {
  const baselineFile = path.join(clone, 'token_catalog', 'kind-baseline.json');
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
  baseline.push('no-kind controls.shared.button');
  writeFileSync(baselineFile, `${JSON.stringify(baseline, null, 2)}\n`);
}

const menuRefusalReasons = [
  'tier 3 entry overlays.shared.menu: template requires contents; supply the structured recipe field',
  'tier 3 entry overlays.shared.menu: template requires layerOrder; supply the structured recipe field',
  'tier 3 entry overlays.shared.menu: template requires variants.variant; supply the structured recipe field',
  'tier 3 entry overlays.shared.menu: template requires defaultVariants.variant; supply the structured recipe field',
];

const contextMenuRefusalReasons = [
  'tier 3 entry overlays.shared.contextMenu: template requires contents; supply the structured recipe field',
  'tier 3 entry overlays.shared.contextMenu: template requires layerOrder; supply the structured recipe field',
  'tier 3 entry overlays.shared.contextMenu: template requires variants.variant; supply the structured recipe field',
  'tier 3 entry overlays.shared.contextMenu: template requires defaultVariants.variant; supply the structured recipe field',
  'tier 3 entry overlays.shared.contextMenu: template requires states; supply the structured recipe field',
];

test('generate step lands Integrate drafts, builds, and records generated components', (t) => {
  const work = createWork(t, 'complete-existing.json', ({ clone }) => {
    removeButtonKind(clone);
    baselineButtonWithoutKind(clone);
  });

  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'generate step');

  assert.equal(run('git', ['status', '--porcelain'], work.clone).stdout, '');
  assert.equal(
    Number(run('git', ['rev-list', '--count', `${beforeHead}..HEAD`], work.clone).stdout.trim()),
    1,
  );
  assert.match(
    run('git', ['log', '-1', '--format=%s'], work.clone).stdout.trim(),
    /^engine: try-gen drafts and generated components/u,
  );

  const catalog = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  const button = catalog.controls.shared.button;
  assert.equal(
    button.$description,
    'Express shared action emphasis, size and button states.',
    'the entry outside app.caelos changed',
  );
  assert.deepEqual(
    {
      kind: button.$extensions['app.caelos'].kind,
      lifecycle: button.$extensions['app.caelos'].lifecycle,
      draftedBy: button.$extensions['app.caelos'].draftedBy,
      gapFill: button.$extensions['app.caelos'].gapFill,
    },
    { kind: 'button', lifecycle: 'draft', draftedBy: 'try-gen', gapFill: 'reference' },
  );
  assert.equal(existsSync(path.join(work.clone, 'generated', 'components', 'Button.tsx')), true);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.equal(record.jobId, 'try-gen');
  assert.ok(record.generated.includes('generated/components/Button.tsx'));
  assert.ok(Array.isArray(record.gaps));
  assert.deepEqual(record.kindBaselineRemoved, ['no-kind controls.shared.button']);
  requireSuccess(
    run(process.execPath, ['scripts/check-kinds.mjs', '--candidate', work.clone], work.clone),
    'kind baseline check after generate',
  );
});

test('generate step with no drafts preserves the catalog and still records gaps', (t) => {
  const work = createWork(t, 'empty.json');
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'empty generate step');
  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
  assert.equal(run('git', ['status', '--porcelain'], work.clone).stdout, '');
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.equal(record.jobId, 'try-gen');
  assert.deepEqual(record.generated, []);
  // Any entry still without a kind is a gap; do not name one, since a run may give it a kind.
  assert.ok(record.gaps.some((gap) => gap.reason === 'missing required field "kind"'), JSON.stringify(record.gaps.slice(0, 3)));
});

test('generate step never downgrades a matched entry to its need kind', (t) => {
  const work = createWork(t, 'empty.json', withOlderButton);
  const expectedComponents = exportedComponents(work.clone);
  requireSuccess(runGenerate(work), 'component-map generate step');

  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.components, expectedComponents);
  assert.deepEqual(record.needComponents, [
    {
      need: 'direct-button', component: 'Button', entry: 'controls.shared.button', via: 'entry',
    },
    {
      need: 'composer-root', entry: 'units.chat.composer-root', via: 'kept',
    },
    {
      need: 'unmapped-input', entry: 'controls.shared.input', via: 'kept',
    },
  ]);
});

test('generate step records and never assigns a component with no content or paint', (t) => {
  const work = createWork(t, 'empty.json', withOlderButton);
  installEmptyComponentFixture(work);

  requireSuccess(runGenerate(work), 'empty-component generate step');

  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.emptyComponents, [{
    entry: 'controls.shared.button', component: 'Button',
  }]);
  assert.deepEqual(
    record.needComponents.find(({ need }) => need === 'direct-button'),
    { need: 'direct-button', entry: 'controls.shared.button', via: 'kept' },
  );
  assert.equal(record.needComponents.some(({ component }) => component === 'Button'), false);
});

test('generate step commit passes the real generated-output catalog check', (t) => {
  const work = createWork(t, 'complete-existing.json', ({ clone }) => removeButtonKind(clone));

  requireSuccess(runGenerate(work), 'generate step');
  const checkEnvironment = { ...process.env };
  delete checkEnvironment.CAELOS_CATALOG_GIT_ROOT;
  const check = run(
    process.execPath,
    ['scripts/check-generated.mjs', '--base', 'HEAD'],
    work.clone,
    checkEnvironment,
  );
  requireSuccess(check, 'real generated-output catalog check');
});

test('generate step refuses a missing complete-existing target with an Integrate fix', (t) => {
  const work = createWork(t, 'missing-existing.json');
  const result = runGenerate(work);
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /controls\.shared\.notInTheCatalog/iu);
  assert.match(`${result.stdout}${result.stderr}`, /fix Integrate(?:'s)? output/iu);
});

test('generate step records a recipe-valid new entry refused as empty by the catalog', (t) => {
  const work = createWork(t, 'new-entry.json');
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'catalog-refused new-entry generate step');
  const controls = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  assert.equal(controls.controls.shared.tryGenControl, undefined);
  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.refusedDrafts, [{
    entry: 'controls.shared.tryGenControl',
    tier: 2,
    case: 'new-entry',
    reasons: ['Added empty entry: controls.shared.tryGenControl'],
  }]);
});

test('generate step lands accepted drafts and records catalog-refused drafts as gaps', (t) => {
  let menuBefore;
  const work = createWork(t, 'mixed-refused.json', ({ clone }) => {
    removeButtonKind(clone);
    const overlays = JSON.parse(readFileSync(path.join(clone, 'token_catalog', '03-overlays.tokens.json'), 'utf8'));
    menuBefore = overlays.overlays.shared.menu.$extensions['app.caelos'];
  });

  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'mixed accepted/refused generate step');

  assert.equal(Number(run('git', ['rev-list', '--count', `${beforeHead}..HEAD`], work.clone).stdout.trim()), 1);
  const controls = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  assert.equal(controls.controls.shared.button.$extensions['app.caelos'].kind, 'button');
  assert.equal(existsSync(path.join(work.clone, 'generated', 'components', 'Button.tsx')), true);
  const overlays = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '03-overlays.tokens.json'), 'utf8'));
  assert.deepEqual(overlays.overlays.shared.menu.$extensions['app.caelos'], menuBefore);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.refusedDrafts, [{
    entry: 'overlays.shared.menu',
    tier: 3,
    case: 'complete-existing',
    reasons: menuRefusalReasons,
  }]);
  assert.ok(record.generated.includes('generated/components/Button.tsx'));
  assert.equal(record.generated.some((file) => file.endsWith('/Menu.tsx')), false);
});

test('generate step records every refused draft without changing the catalog or committing', (t) => {
  const work = createWork(t, 'all-refused.json');
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'all-refused generate step');

  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
  assert.equal(run('git', ['status', '--porcelain'], work.clone).stdout, '');
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.generated, []);
  assert.deepEqual(record.refusedDrafts, [
    {
      entry: 'overlays.shared.menu', tier: 3, case: 'complete-existing', reasons: menuRefusalReasons,
    },
    {
      entry: 'overlays.shared.contextMenu', tier: 3, case: 'complete-existing', reasons: contextMenuRefusalReasons,
    },
  ]);
});

test('generate step refuses an unknown draft token reference and lands valid drafts', (t) => {
  let badgeBefore;
  const work = createWork(t, 'unknown-reference.json', ({ clone }) => {
    removeButtonKind(clone);
    const controls = JSON.parse(readFileSync(path.join(clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
    badgeBefore = controls.controls.shared.badge;
  });

  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'unknown-reference generate step');

  assert.equal(Number(run('git', ['rev-list', '--count', `${beforeHead}..HEAD`], work.clone).stdout.trim()), 1);
  const controls = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  assert.equal(controls.controls.shared.button.$extensions['app.caelos'].kind, 'button');
  assert.deepEqual(controls.controls.shared.badge, badgeBefore);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.refusedDrafts, [{
    entry: 'controls.shared.badge',
    tier: 2,
    case: 'complete-existing',
    reasons: ['unknown token reference {primitives.shared.typography.tone.supporting}'],
  }]);
});

test('generate step cascades refusal from an unknown-reference draft to its dependent', (t) => {
  const work = createWork(t, 'cascading-unknown-reference.json');
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();
  const result = runGenerate(work);
  requireSuccess(result, 'cascading unknown-reference generate step');

  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
  const record = JSON.parse(readFileSync(path.join(work.job, 'generated-components.json'), 'utf8'));
  assert.deepEqual(record.refusedDrafts.map(({ entry }) => entry), [
    'controls.shared.tryGenSource',
    'controls.shared.tryGenDependent',
  ]);
  assert.ok(record.refusedDrafts.every(({ reasons }) => reasons.length > 0));
});

test('generate step fails when the recipe check refusal names no drafted entry', (t) => {
  const work = createWork(t, 'complete-existing.json', ({ clone }) => {
    removeButtonKind(clone);
    const catalogFile = path.join(clone, 'token_catalog', '03-overlays.tokens.json');
    const catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
    catalog.overlays.shared.contextMenu.$extensions['app.caelos'].kind = 'menu';
    writeFileSync(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
  });

  const before = catalogSnapshot(work.clone);
  const beforeStatus = run('git', ['status', '--porcelain', '--', 'token_catalog'], work.clone).stdout;
  const result = runGenerate(work);
  assert.notEqual(result.status, 0);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /tier 3 entry overlays\.shared\.contextMenu: template requires layerOrder/iu);
  assert.match(output, /recipe check/iu);
  assert.match(output, /fix the unrelated catalog refusal/iu);
  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['status', '--porcelain', '--', 'token_catalog'], work.clone).stdout, beforeStatus);
});

test('generate step fails when an approved new kind has no catalog entry or draft', (t) => {
  const work = createWork(t, 'empty.json', ({ job }) => {
    writeJobJson(job, 'kind-decisions.json', {
      needs: [
        { need: 'missing-primary', decision: 'new absent-control' },
        { need: 'missing-secondary', decision: 'new absent-control' },
      ],
    });
    writeJobJson(job, 'integrate.json', {
      jobId: 'try-gen',
      drafts: [],
      gaps: [{
        need: 'missing-secondary',
        entry: 'none',
        gapFill: 'reference',
        flagged: true,
        detail: 'Integrate could not supply the required absent-control recipe fields.',
        neededKind: 'absent-control',
      }],
    });
  });
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();

  const result = runGenerate(work);

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}${result.stderr}`,
    /approved new kind "absent-control" has no catalog entry \(needs: missing-primary, missing-secondary; integrate said: Integrate could not supply the required absent-control recipe fields\.\)/u,
  );
  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
});

test('generate step passes when an approved new kind has a landed draft', (t) => {
  const work = createWork(t, 'complete-existing.json', ({ clone, job }) => {
    removeButtonKind(clone);
    baselineButtonWithoutKind(clone);
    writeJobJson(job, 'kind-decisions.json', {
      needs: [{ need: 'existing-button-template', decision: 'new button' }],
    });
  });

  requireSuccess(runGenerate(work), 'landed new-kind generate step');

  const controls = JSON.parse(readFileSync(path.join(work.clone, 'token_catalog', '02-controls.tokens.json'), 'utf8'));
  assert.equal(controls.controls.shared.button.$extensions['app.caelos'].kind, 'button');
});

test('generate step passes when an approved new kind already has a catalog entry', (t) => {
  const work = createWork(t, 'empty.json', ({ clone, job }) => {
    withOlderButton({ clone });
    writeJobJson(job, 'kind-decisions.json', {
      needs: [{ need: 'existing-button-template', decision: 'new button' }],
    });
  });

  requireSuccess(runGenerate(work), 'existing new-kind generate step');
});

test('generate step fails when an approved new kind has only a refused draft', (t) => {
  const work = createWork(t, 'new-entry.json', ({ job }) => {
    writeJobJson(job, 'kind-decisions.json', {
      needs: [{ need: 'new-control', decision: 'new try-gen-control' }],
    });
  });
  const before = catalogSnapshot(work.clone);
  const beforeHead = run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim();

  const result = runGenerate(work);

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /approved new kind "try-gen-control" has no catalog entry/u);
  assert.deepEqual(catalogSnapshot(work.clone), before);
  assert.equal(run('git', ['rev-parse', 'HEAD'], work.clone).stdout.trim(), beforeHead);
});

test('generate step with only extend and reuse decisions behaves as before', (t) => {
  const work = createWork(t, 'empty.json', ({ job }) => {
    writeJobJson(job, 'kind-decisions.json', {
      needs: [
        { need: 'extended-button', decision: 'extend button' },
        { need: 'reused-input', decision: 'reuse input' },
      ],
    });
  });

  requireSuccess(runGenerate(work), 'non-new decisions generate step');
});
