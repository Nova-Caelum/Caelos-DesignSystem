// The page of the recipe cards: each card as it is written for each platform, or the reason why it is not.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cardAudit } from '../atelier-engine/lib/card-audit.mjs';
import { camel, cardIn, entries, listOf, must, nameOf, takesOne, toProps } from '../atelier-engine/lib/card-parts.mjs';
import { lastSignoffs, signoffsFile } from '../atelier-engine/lib/card-signoffs.mjs';
import { loadCatalog, loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import { readCatalogDirectory } from '../atelier-engine/steps/openeasel-template.mjs';

const PLATFORMS = [['desktop', 'Desktop'], ['mobile', 'Phone']];

// The states of a card, and the props that make its component show one. A state that a mouse or a keyboard makes
// answers to data-state, which only a viewer sets.
const statesOf = ({ fixed: { states } }) => {
  const rows = entries(states).some(([name]) => name === 'default') ? [states] : entries(states).map(([, looks]) => looks);
  const names = new Set(rows.flatMap(Object.keys).filter((name) => name !== 'precedence'));
  return names.size ? [...names] : ['default'];
};
const showing = (card, state) => {
  if (state === 'default') return {};
  return Object.hasOwn(card.props, state) ? { [camel(state)]: true } : { 'data-state': state };
};

// A card with a behavior file also needs what the app gives it. This page is only data, so it says that the card needs
// it, and StateCard.tsx gives it.
const fromApp = (audit, id) => (audit.behavior(id) ? { behavior: {} } : {});
// A card that lies over the page, such as a menu, stops the page under it and takes the keyboard. Here it is a picture.
const still = (card) => card.fixed.anatomy.root.position === 'fixed';

// One row for each choice of the card: every variant in every size, then the same with each switch on. A switch that
// is a state has a column instead. A switch with its own row of looks has the same look for every variant, so it is
// shown on the first one. With a switch on, each slot for one thing is filled: an icon-only Button needs its icon.
function rowsOf(card, recipes) {
  const props = entries(card.props);
  const states = statesOf(card);
  const looks = new Set(entries(card.fixed.states).map(([name]) => name));
  const example = card.examples.default;
  const single = entries(card.slots).filter(([, slot]) => takesOne(slot))
    .map(([name, slot]) => [name, example[name] ?? recipes.cards.get(cardIn(slot))?.examples.default]);
  const filled = Object.fromEntries(single.filter(([, value]) => value !== undefined));
  const choices = props.filter(([, prop]) => Array.isArray(prop.enum)).reduce(
    (rows, [name, prop]) => rows.flatMap((row) => prop.enum.map((value) => ({ ...row, [name]: value }))), [{}]);
  const switches = props.filter(([name, prop]) => prop.type === 'boolean' && !states.includes(name)).map(([name]) => name);
  const first = (row) => Object.entries(row).every(([name, value]) => !looks.has(value) || value === card.props[name].default);
  return [
    ...choices.map((row) => ({ title: Object.values(row), props: toProps(card, { ...example, ...row }, recipes) })),
    ...switches.flatMap((name) => choices.filter((row) => !looks.has(name) || first(row)).map((row) => ({
      title: [...Object.values(row).filter((value) => !looks.has(name) || !looks.has(value)), name],
      props: toProps(card, { ...filled, ...row, [name]: true }, recipes),
    }))),
  ];
}

// The recipe cards of the catalog, or nothing when it has none. `cards` is what the component build says of them.
export function readCards(directory, cards) {
  if (!cards.written.length && !cards.notBuilt.length) return undefined;
  const root = path.dirname(directory);
  const recipes = loadRecipes(path.join(root, 'recipes'), { catalog: loadCatalog(directory) });
  const audit = cardAudit({ root, catalog: readCatalogDirectory(directory) });
  const log = path.join(root, signoffsFile);
  return { recipes, audit, signoffs: lastSignoffs(existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : []), ...cards };
}

// The states of one written card, each with the props that show it: what the component must have, and the state.
export function liveCard({ recipes, audit, written }, id) {
  const found = written.find(({ card, platform }) => card === id && platform === 'desktop');
  if (!found) return undefined;
  const card = recipes.cards.get(id);
  const props = toProps(card, Object.fromEntries(must(card).map((name) => [name, card.examples.default[name]])), recipes);
  return { componentName: `${found.platform}/${found.name}`, still: still(card), states: statesOf(card).map((state) => [state, { ...props, ...fromApp(audit, id), ...showing(card, state) }]) };
}

export function cardsPage({ recipes, audit, signoffs, written, notBuilt }, sourceUrl) {
  const familyOf = (id, platform) => {
    const card = recipes.cards.get(id);
    const signed = card.lifecycle === 'promoted' ? signoffs.get(`${id} on ${platform}`) : undefined;
    const canon = signed && { since: signed.date, href: `${sourceUrl}/${signoffsFile}` };
    return { card, path: `${platform}.${id}`, title: nameOf(card), lifecycle: card.lifecycle, ...(canon && { canon }), states: [], cards: {}, recipe: '{}', incomplete: false };
  };
  function builtRows({ card: id, platform, name, glyphsLeftOut }) {
    const { card, ...family } = familyOf(id, platform);
    const source = `recipes/${id}.yaml`;
    // A card with no state shows every name of its list instead, such as every icon.
    const listed = entries(card.props).find(([, prop]) => listOf(prop));
    const columns = listed
      ? [...audit.drawings(listOf(listed[1])).keys()].filter((value) => !glyphsLeftOut.some(({ glyph }) => glyph === value))
        .map((value) => [value, { [listed[0]]: value }])
      : statesOf(card).map((state) => [state, showing(card, state)]);
    return rowsOf(card, recipes).map(({ title, props }) => ({
      ...family,
      path: [family.path, ...title].join('.'), title: [name, ...title].join(' · '), recipe: JSON.stringify(props, null, 2),
      leftOut: glyphsLeftOut, componentName: `${platform}/${name}`, states: columns.map(([column]) => column),
      cards: Object.fromEntries(columns.map(([column, more]) => [column, {
        tokens: [], source, sourceHref: `${sourceUrl}/${source}`, sourcePath: id, lifecycle: card.lifecycle, still: still(card), props: { ...props, ...fromApp(audit, id), ...more },
      }])),
    }));
  }
  return {
    file: 'recipes', id: 'tier-recipes', title: 'Built components',
    categories: PLATFORMS.map(([platform, name]) => ({
      name,
      families: [
        ...written.filter((item) => item.platform === platform).flatMap(builtRows),
        ...notBuilt.filter((item) => item.platform === platform).map(({ card: id, reason }) => {
          const { card, ...family } = familyOf(id, platform);
          return { ...family, skipReason: reason };
        }),
      ],
    })),
  };
}
