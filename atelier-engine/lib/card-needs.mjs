// The components of one screen, and what each one still needs. Diagnose writes the rows (card-needs.json), the pause puts
// a person's answers in them (card-decisions.json), and Integrate, Generate and the reports read those.
//
// A row: { id, tier, platform, status, needs, inside }. `needs` is every place on the screen that uses the component, and
// `inside` is what sits in it: { need, id }. A component that Match found nothing for has the id "none", a `name` and
// `what` it is. The status is one of:
//   has-card        a card serves the platform of the job: there is nothing to draft
//   other-platform  the card is for the other platform. One id has one card, so a person decides
//   no-card         known, or named by a person, and it has no card yet: Integrate drafts one
//   new             Match found nothing: a person says if it becomes a component
// A row that a person made with the answer new:<id> has `yes`: { words, date }, the answer and its day.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { serves } from './catalog-platform.mjs';
import { isWidget } from './kind-vocabulary.mjs';
import { loadCatalog, loadRecipes } from './recipe.mjs';

export const NONE = 'none';
const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));
const FULL_ID = /^[a-z][a-z-]*(?:\.[A-Za-z][\w-]*){2}$/u;

// What the design system has: its cards, `lib` with the shared looks beside them, and the catalog entries that a component
// can have.
export function knownComponents(root = repositoryRoot) {
  const catalog = loadCatalog(path.join(root, 'token_catalog'));
  const { cards, pieces, lib } = loadRecipes(path.join(root, 'recipes'), { catalog });
  const entries = new Set([...catalog.groups].filter((name) => FULL_ID.test(name)));
  const families = new Set([...entries, ...cards.keys()].map((id) => id.split('.').slice(0, 2).join('.')));
  return { cards, pieces, lib, entries, families };
}

const TIERS = ['base', 'primitives', 'controls', 'overlays', 'patterns', 'units', 'regions'];
export const tierOf = (id) => TIERS.indexOf(id.split('.')[0]);
export const exists = (id, { cards, entries }) => cards.has(id) || entries.has(id);
// Only Daniel adds a component to the design system. His yes is { component, words, date } in card-rules.exceptions.json.
export const lacksYes = (id, design, entries) => !exists(id, design) && !entries.some(({ component }) => component === id);
// What is wrong with the id of a component that does not exist yet. Undefined when it is a good one.
export function wrongNewId(id, known) {
  if (!FULL_ID.test(id)) return 'it needs a full id, with three parts';
  const family = id.split('.').slice(0, 2).join('.');
  return known.families.has(family) ? undefined : `there is no ${family} in the design system; it has ${[...known.families].sort().join(', ')}`;
}

function statusOf(id, platform, { cards }) {
  if (!cards.has(id)) return 'no-card';
  return serves(cards.get(id).platform, platform) ? 'has-card' : 'other-platform';
}
const known = (id, platform, design) => ({ id, tier: design.cards.get(id)?.tier ?? tierOf(id), platform, status: statusOf(id, platform, design) });

const nothing = ({ match }) => match === 'none' || match === 'none, new kind';

export function cardNeeds({ needs, matches, platform, design }) {
  const wanted = new Map(needs.map((need) => [need.id, need]));
  const rowFor = new Map(matches.map((row) => [row.need, row]));
  const container = (id) => wanted.get(id)?.partOf ?? rowFor.get(id)?.parent ?? wanted.get(id)?.parent;
  // A piece is not a use of its own: a slot or a part of the component around it, or a part that has no identity.
  const isPiece = (id) => {
    const row = rowFor.get(id);
    const need = wanted.get(id);
    if (!row || !need) return true;
    const part = typeof need.partOf === 'string';
    if (row.match === 'none') return need.markup === true || (part && !isWidget(need.role));
    if (nothing(row) || !(part || row.slot)) return false;
    return rowFor.get(container(id))?.match === row.match;
  };
  // The nearest place around a need that is a use of its own.
  const around = (id) => {
    const seen = new Set([id]);
    let at = container(id);
    while (at && isPiece(at) && !seen.has(at)) { seen.add(at); at = container(at); }
    return at;
  };

  const rows = new Map();
  for (const { need, match, kind } of matches) {
    if (isPiece(need)) continue;
    const { role, what, purpose, parts = [], newParts = [] } = wanted.get(need);
    const isNew = nothing({ match });
    // A passive element has the role "visual", which says nothing. Its parts tell one from another.
    const name = kind ?? (role === 'visual' ? ['visual', ...new Set([...parts, ...newParts])].join(' ') : role);
    const key = isNew ? `new ${name}` : match;
    if (!rows.has(key)) {
      rows.set(key, {
        ...(isNew ? { id: NONE, name, what: [what, purpose].filter(Boolean).map((text) => text.replace(/\.?$/u, '.')).join(' '), tier: null, platform, status: 'new' }
          : known(match, platform, design)),
        needs: [], inside: [],
      });
    }
    rows.get(key).needs.push(need);
  }
  const holder = new Map([...rows.values()].flatMap((row) => row.needs.map((need) => [need, row])));
  for (const { need } of matches) {
    const row = holder.get(need);
    const outer = row && holder.get(around(need));
    if (outer && outer !== row) outer.inside.push({ need, id: row.id });
  }
  return [...rows.values()];
}

// The rows with a person's answers in them. `answerFor(row)` is { id, yes } for a new row, without an id for one that is
// not made now. Two rows that end with one id are one component.
export function decided(rows, platform, design, answerFor) {
  const ids = new Map();
  const out = new Map();
  for (const row of rows) {
    const { id, yes } = row.status === 'new' ? answerFor(row) : row;
    if (id) row.needs.forEach((need) => ids.set(need, id));
    const key = id ?? `new ${row.name}`;
    const own = id && row.status === 'new' ? { ...known(id, platform, design), ...(yes && { yes }) } : { ...row };
    const before = out.get(key);
    out.set(key, {
      ...(before ?? own), needs: [...(before?.needs ?? []), ...row.needs], inside: [...(before?.inside ?? []), ...row.inside],
    });
  }
  return [...out.values()].map((row) => ({
    ...row, inside: row.inside.map(({ need, id }) => ({ need, id: ids.get(need) ?? id })).filter(({ id }) => id === NONE || id !== row.id),
  }));
}
