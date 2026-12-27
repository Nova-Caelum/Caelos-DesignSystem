// Copies of this design system for the tests of the sign-offs. The log and the cards start as if Daniel had signed
// nothing, so that a sign-off in this repository changes no test.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fingerprintOf, readComponents, signoffsFile } from '../../atelier-engine/lib/card-signoffs.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const PERMISSION = 'overlays.shared.alert-permission';
export const QUESTION = 'overlays.shared.alert-question';
export const FIELD = 'controls.shared.input';
export const BUTTON = 'controls.shared.button';
export const ICON = 'primitives.shared.icon';
export const MENU = 'overlays.shared.flow-item-menu';
export const SIGNED = [PERMISSION, QUESTION, FIELD];

// Without the variables that point Git at another repository. A copy has no node_modules, so packages come from here.
const modules = [path.join(root, 'node_modules'), process.env.NODE_PATH].find((folder) => folder && existsSync(folder));
export const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'CAELOS_CATALOG_GIT_ROOT')), NODE_PATH: modules };

export const recipe = (id) => `recipes/${id}.yaml`;
export function filesOf(folder) {
  const file = (name) => path.join(folder, name);
  const read = (name) => readFileSync(file(name), 'utf8');
  const write = (name, text) => writeFileSync(file(name), text);
  const edit = (name, change) => {
    const text = read(name);
    const next = change(text);
    if (next === text) throw new Error(`the test changed nothing in ${name}`);
    write(name, next);
  };
  const editJson = (name, change) => edit(name, (text) => {
    const data = JSON.parse(text);
    return `${JSON.stringify(change(data) ?? data, null, 2)}\n`;
  });
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=/dev/null',
    '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args], { encoding: 'utf8', env }).trim();
  return {
    folder, file, read, write, edit, editJson, git,
    log: () => JSON.parse(read(signoffsFile)),
    remove: (name) => rmSync(file(name)),
    lifecycle: (id, value) => edit(recipe(id), (text) => text.replace(/^lifecycle: \w+/m, `lifecycle: ${value}`)),
    build: () => execFileSync(process.execPath, [path.join(root, 'scripts/generate-components.mjs'), '--catalog', file('token_catalog'),
      '--out', file('generated/components')], { cwd: root, env, stdio: 'pipe' }),
    commit: (message) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); },
  };
}

// The whole repository, in a new folder and as one commit. `done` deletes it.
export function draftDesign() {
  const work = mkdtempSync(path.join(tmpdir(), 'sign-offs-'));
  const folder = path.join(work, 'design');
  const left = new Set(['.git', 'node_modules', path.join(root, 'viewer/dist')]);
  cpSync(root, folder, { recursive: true, filter: (from) => !left.has(path.basename(from)) && !left.has(path.resolve(from)) });
  const design = filesOf(folder);
  for (const file of readdirSync(path.join(folder, 'recipes')).filter((name) => name.endsWith('.yaml'))) {
    design.write(`recipes/${file}`, design.read(`recipes/${file}`).replace(/^lifecycle: promoted/m, 'lifecycle: draft'));
  }
  design.write(signoffsFile, '[]\n');
  design.git('init', '-q');
  return { ...design, work, first: design.commit('no sign-off'), done: () => rmSync(work, { recursive: true, force: true }) };
}

export const entryOf = (folder, card, more = {}) => ({
  card, platform: 'desktop', lifecycle: 'promoted', date: '2026-12-26', words: 'made-up words of a test', agent: 'chief-pm',
  session: '00000000-0000-4000-8000-000000000000', commit: 'c4f05f0000000000000000000000000000000000',
  pull_request: 'https://github.com/Nova-Caelum/Caelos-DesignSystem/pull/247',
  evidence: [{ where: 'https://example.com/review', shows: 'the component on its review page' }],
  fingerprint: fingerprintOf(readComponents(folder).parts(card, more.platform ?? 'desktop')), ...more,
});
