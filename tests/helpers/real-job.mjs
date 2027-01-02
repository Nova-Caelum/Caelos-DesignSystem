// A job folder with the real outputs of Craft and Match for the phone's chat screen (the recorded run try-apply-chat-6).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { knownComponents } from '../../atelier-engine/lib/card-needs.mjs';
import { diagnose } from '../../atelier-engine/steps/diagnose.mjs';
import { catalogFiles } from '../../atelier-engine/steps/generate.mjs';

export const root = fileURLToPath(new URL('../..', import.meta.url));
export const run6 = path.join(root, 'tests/fixtures/adversarial-seams/run6');
export const write = (folder, name, value) => writeFileSync(path.join(folder, name), `${JSON.stringify(value, null, 2)}\n`);
export const read = (folder, name) => JSON.parse(readFileSync(path.join(folder, name), 'utf8'));

const productUnits = '05-product-units.tokens.json';

function restoreRun6Rows(catalog) {
  const { rows } = read(run6, 'rows-at-recording.json');
  Object.assign(catalog.units.chat, rows.units.chat);
}

export function catalogOfThatDay() {
  const catalog = catalogFiles();
  restoreRun6Rows(catalog.find(({ name }) => name === productUnits).value);
  return catalog;
}

// The Diagnose CLI reads its catalog from disk in the test clone.
export function restoreRun6RowsInClone(clone) {
  const file = path.join('token_catalog', productUnits);
  const catalog = read(clone, file);
  restoreRun6Rows(catalog);
  write(clone, file, catalog);
}

// The cards on the day of that run. The engine lands more of them. A test of that run, or of a component without a card,
// stays the same when it does, or the commit hook would refuse what the engine lands.
const CARDS = ['controls.shared.button', 'controls.shared.button-answer', 'controls.shared.button-menu-row', 'overlays.shared.alert-permission',
  'overlays.shared.alert-question', 'overlays.shared.flow-item-menu', 'primitives.shared.icon'];
export function designOfThatDay() {
  const known = knownComponents(root);
  return { ...known, cards: new Map([...known.cards].filter(([id]) => CARDS.includes(id))) };
}
// Takes the later cards out of a copy of the design system, and gives their ids. A later card that one of those cards
// holds today stays: without it, that card does not build. What belongs only to a card that goes, goes too: its sign-off,
// and a shape that no other recipe uses.
export function dropLaterCards(copy) {
  const { cards } = knownComponents(copy);
  const stay = new Set(CARDS);
  for (const id of stay) for (const [, held] of JSON.stringify(cards.get(id)).matchAll(/"component":"([^"]+)"/gu)) stay.add(held);
  const later = [...cards.keys()].filter((id) => !stay.has(id));
  const recipes = path.join(copy, 'recipes');
  const shapesOf = (file) => [...readFileSync(path.join(recipes, file), 'utf8').matchAll(/\bshape: ([\w-]+)/gu)].map(([, shape]) => shape);
  const theirs = new Set(later.flatMap((id) => shapesOf(`${id}.yaml`)));
  for (const id of later) rmSync(path.join(recipes, `${id}.yaml`));
  const used = new Set(readdirSync(recipes).filter((file) => file.endsWith('.yaml')).flatMap(shapesOf));
  const shapes = path.join(recipes, 'shapes.yaml');
  const left = [...theirs].filter((shape) => !used.has(shape))
    .reduce((text, shape) => text.replace(new RegExp(`^  ${shape}:\\n(?: {4}.*\\n)+`, 'mu'), ''), readFileSync(shapes, 'utf8'));
  writeFileSync(shapes, left);
  const signoffs = path.join('token_catalog', 'signoffs.json');
  write(copy, signoffs, read(copy, signoffs).filter(({ card }) => !later.includes(card)));
  return later;
}

// `change` edits the needs and the matches of the copy. `store` shares the answers with the other jobs of `parent`.
export async function realJob(t, { id = 'try-apply-chat-6', parent, store = false, change, job = {} } = {}) {
  const home = parent ?? mkdtempSync(path.join(tmpdir(), 'real-job-'));
  if (!parent) t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = path.join(home, id);
  mkdirSync(folder);
  for (const name of ['wireframe.json', 'match.json', 'behaviours.json', 'source-screen']) cpSync(path.join(run6, name), path.join(folder, name));
  write(folder, 'job.json', { ...read(run6, 'job.json'), id, ...(store && { kindAnswers: path.join(home, 'kind-answers.json') }), ...job });
  if (change) {
    const [wireframe, match] = ['wireframe.json', 'match.json'].map((name) => read(folder, name));
    change({ needs: wireframe.needs, matches: match.matches });
    write(folder, 'wireframe.json', wireframe);
    write(folder, 'match.json', match);
  }
  await diagnose({ jobFolder: folder, catalog: catalogOfThatDay(), design: designOfThatDay() });
  return { folder, parent: home };
}
