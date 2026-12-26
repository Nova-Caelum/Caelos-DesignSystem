// A recipe card in, its component out: React and CSS for one platform, or every reason why not.
// Pure: it reads nothing and writes nothing. How a card is read is recipes/README.md.
import { serves } from './catalog-platform.mjs';
import { writeCss } from './card-css.mjs';
import { entries, nameOf, readCard, toProps } from './card-parts.mjs';
import { writeReact } from './card-react.mjs';

// `card` is checked (loadRecipes), `recipes` is what loadRecipes gives, and `audit` is cardAudit.
// `holders` are the cards around this one, for a card inside another.
export function writeCard(card, { recipes, platform, audit }, holders = []) {
  const name = nameOf(card);
  if (!serves(card.platform, platform)) {
    return { name, status: 'refused', reasons: [`${card.id} is a ${card.platform} card, not a ${platform} one`] };
  }
  if (holders.includes(card.id)) return { name, status: 'refused', reasons: [`${card.id} holds itself`] };
  const reasons = new Set();
  const say = (reason) => reasons.add(reason);
  for (const other of recipes.cards.values()) {
    if (other.id !== card.id && nameOf(other) === name && serves(other.platform, platform)) say(`${card.id} and ${other.id} are both called ${name}`);
  }
  const model = readCard(card, { recipes, platform, audit, say, holders });
  const { css, used } = writeCss(model);
  const react = writeReact(model);
  for (const link of used) audit.value(link, platform).forEach(say);
  const sentences = [...new Set([...entries(card.fixed.behavior).map(([key]) => key), ...react.sentences.map(({ part }) => part)])];
  for (const key of sentences) audit.sentence(card.id, key).forEach(say);
  // A card that holds a refused card cannot be built.
  for (const target of react.held) (writeCard(target, { recipes, platform, audit }, [...holders, card.id]).reasons ?? []).forEach(say);
  if (reasons.size) return { name, status: 'refused', reasons: [...reasons] };
  return {
    name,
    status: 'clean',
    files: { [`${name}.tsx`]: react.text, [`${name}.css`]: css },
    manifest: {
      id: card.id, name, platform, element: model.element,
      holds: react.held.map(({ id }) => id).sort(),
      values: [...used].sort(),
      // What the app supplies, with what it gives today. `settings` are the names that the `host` prop takes.
      host: { settings: model.settings?.names ?? null, today: card.fixed['needs-from-host'] ?? {} },
      // The lines that this platform does not have.
      leftOut: model.leftOut,
      glyphsLeftOut: react.glyphsLeftOut,
      // What only the behavior code does: each sentence on the card, and each one that a screen reader hears.
      behavior: { written: model.behaves, sentences, heard: react.sentences },
    },
  };
}

// index.ts of one platform: what the package offers. With no card built it offers nothing, and is still a module.
export function writeIndex(written) {
  const lines = written.map(({ name }) => name).sort().map((name) => `export { ${name}, type ${name}Props } from './${name}';`);
  return `// Written by the engine from the recipe cards. Do not edit it.\n${(lines.length ? lines : ['export {};']).join('\n')}\n`;
}

// An example on a card, as the props of its component: exampleProps(card, example, recipes).
export { toProps as exampleProps };
