// Writes done-proof checks that compare a viewer tier with its generated Figma reference page.
//
// Daniel, 2026-12-03: the viewer must be "pixel identical to Figma's organizational system",
// not to Figma's pixels; every card block uniform and aligned, with the lower provenance
// blocks collapsed. So these checks compare only numbers that do not depend on how tall a
// card's lower blocks are: everything is measured inside its nearest structural parent,
// and vertical positions only where nothing of variable height sits above them. Cards are
// paired by slot (line k, place j), because catalog-only entries shift later cards one
// slot along; the blocks inside a card are paired by catalog path.
//
// The viewer side of the contract (markup the viewer must carry):
//   [data-figma-page=<page id>]                    the tier's board
//     [data-figma-guide] > [data-block=guide-title|guide-summary|guide-reading]
//     [data-figma-category=<name>] > [data-block=heading|description|status]
//       [data-figma-family=<name>] > [data-block=identity] > [data-block=identity-name|identity-lines]
//                                  > [data-block=variants] > [data-line=<k>] > [data-slot=<j>]
//         [data-figma-card=<catalog path>] > [data-block=title|readout|specimen|status|source|details]
//           [data-block=specimen] > [data-specimen-mark]
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest } from './manifest.mjs';

const pageIds = { 'tier-0': '234:6889', 'tier-1': '362:4233', 'tier-2': '377:6179' };
// line-height is not compared as a value: the reference writes Figma's "auto" as CSS "normal";
// the rendered result is compared through height and y.
const text = ['x', 'y', 'width', 'height', 'color', 'font-size', 'font-weight', 'letter-spacing'];
const radii = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
// Families whose Figma specimen draws the value itself; elsewhere Figma prints placeholder
// words ("Static parameter", "Parameter") and the viewer keeps its own drawing. Where a
// drawn family prints words instead (space px-0, sizes wider than the bed), the viewer draws
// the value and nothing is compared. Opacity is not compared: the snapshot stores it to three
// decimals (6/255 reads 0.024); viewer-specimens FC-1b proves the exact catalog value.
const drawnFamilies = new Set(['color', 'space', 'size', 'radius', 'opacity', 'type / size', 'type / line', 'type / weight']);

const q = (value) => JSON.stringify(String(value));
const ref = (figmaId) => `[data-figma-id=${q(figmaId)}]`;

export function controlsSectionRole(node, roles) {
  return roles.get(node.id) ?? (node.n === 'Specimen' ? 'specimen'
    : node.n === 'Density labels' ? 'density-labels'
    : /^Panda ·/u.test(node.s ?? '') ? 'panda'
    : /^Shared choice ·/u.test(node.s ?? '') ? 'shared-choice'
    : /^Variants and states/u.test(node.s ?? '') ? 'variants' : 'description');
}

// Snapshot-only alignment geometry: each section keeps its anatomy position and
// each line takes the maximum height of that section across its cards. No viewer
// measurements enter the expected shift.
export function alignedFamilyGrowth(snapshot, family) {
  const indices = new Map(snapshot.nodes.map((node, index) => [node.id, index]));
  const nodeFor = (id) => snapshot.nodes[indices.get(id)];
  let growth = 0;
  return (family.items ?? []).map((item) => {
    const before = growth;
    if (item.kind !== 'line') return { before, growth: 0 };
    const sections = item.cards.map((card) => {
      const roles = new Map(Object.entries(card.blocks).map(([role, block]) => [block.figmaId, role]));
      return snapshot.nodes.filter((node) => node.parent === indices.get(card.figmaId)).map((node) => ({
        role: controlsSectionRole(node, roles),
        height: node.box[3],
      }));
    });
    const tracks = new Map();
    for (const card of sections) for (const { role, height } of card) tracks.set(role, Math.max(tracks.get(role) ?? 0, height));
    const gap = nodeFor(item.cards[0].figmaId).L?.g ?? 0;
    const height = [...tracks.values()].reduce((sum, value) => sum + value, 0) + (tracks.size - 1) * gap;
    const delta = height - nodeFor(item.figmaId).box[3];
    growth += delta;
    return { before, growth: delta, height, tracks: Object.fromEntries(tracks), gap };
  });
}

export async function tierChecks(tier, { targetUrl, referenceUrl, snapshot, paintExceptions = [] }) {
  const paintException = new Set(paintExceptions.map(({ card, block }) => `${card}\u0000${block}`));
  const manifest = await readManifest(tier);
  const indexOf = new Map(snapshot.nodes.map((node, index) => [node.id, index]));
  const childrenOf = (figmaId) => snapshot.nodes.filter((node) => node.parent === indexOf.get(figmaId));
  const boxOf = (figmaId) => snapshot.nodes[indexOf.get(figmaId)].box;
  // Daniel, 2026-12-03: every block in a row is aligned. Where Figma's own cards hug their
  // content, a block sits above its row's common top (or a bed is shorter than its row's
  // tallest); the viewer aligns it, so only that block's top (and the bed's height) is not
  // compared. Derived from the snapshot alone, never from what the viewer renders.
  const outOfStep = new Map();
  const markOutOfStep = (cards) => {
    for (const role of ['title', 'readout', 'specimen', 'status', 'source']) {
      const placed = cards.filter((card) => card.blocks[role]).map((card) => {
        const [, top, , height] = boxOf(card.blocks[role].figmaId);
        return { card, y: top - boxOf(card.figmaId)[1], height };
      });
      const rowTop = Math.max(...placed.map(({ y }) => y));
      const rowHeight = Math.max(...placed.map(({ height }) => height));
      for (const { card, y, height } of placed) {
        const exempt = [...(rowTop - y > 0.5 ? ['y'] : []), ...(role === 'specimen' && rowHeight - height > 0.5 ? ['height'] : [])];
        if (exempt.length) outOfStep.set(`${card.id}\u0000${role}`, exempt);
      }
    }
  };
  const minus = (properties, exempt) => properties.filter((property) => !exempt.includes(property));
  const page = `[data-figma-page=${q(pageIds[tier])}]`;
  const guideFigma = snapshot.nodes.find((node) => node.parent === -1 && /Review guide/u.test(node.n));
  const guide = `${page} [data-figma-guide]`;
  const within = (delivered, reference) => ({ within: { delivered, reference } });
  const pair = (delivered, reference, scope) => ({ delivered, reference, ...(scope ? within(...scope) : {}) });
  const groups = Object.fromEntries(['guide', 'columnTops', 'categories', 'categoryText', 'firstFamilies', 'families',
    'familyColumns', 'identityText', 'firstLines', 'lines', 'slots', 'itemCards', 'labels', 'blocks', 'blockText',
    'cardText', 'cardTextPaint', 'cardTextRow', 'specimens', 'specimensRow', 'marks'].map((key) => [key, []]));

  if (guideFigma) {
    const children = childrenOf(guideFigma.id);
    ['guide-title', 'guide-summary', 'guide-reading'].forEach((block, index) => {
      if (children[index]) groups.guide.push(pair(`${guide} [data-block=${q(block)}]`, ref(children[index].id), [guide, ref(guideFigma.id)]));
    });
  }
  const topOfColumn = new Set();
  // A page without a review guide anchors its category pairs to the first category of the
  // first column: positions must not depend on how the canvas happens to be panned.
  const firstCategory = manifest.categories[0];
  const anchored = () => (guideFigma ? [guide, ref(guideFigma.id)]
    : [`${page} [data-figma-category=${q(firstCategory.name)}]`, ref(firstCategory.figmaId)]);
  for (const category of manifest.categories) {
    const frame = `${page} [data-figma-category=${q(category.name)}]`;
    const scope = anchored();
    groups.categories.push(pair(frame, ref(category.figmaId), scope));
    if (!topOfColumn.has(category.column)) { topOfColumn.add(category.column); groups.columnTops.push(pair(frame, ref(category.figmaId), anchored())); }
    const headerIds = childrenOf(category.figmaId).filter((node) => node.t === 'TEXT');
    ['heading', 'description', 'status'].forEach((block, index) => {
      if (headerIds[index]) groups.categoryText.push(pair(`${frame} [data-block=${q(block)}]`, ref(headerIds[index].id), [frame, ref(category.figmaId)]));
    });
    category.families.forEach((family, familyIndex) => {
      const duplicateName = manifest.categories.flatMap((entry) => entry.families).filter((entry) => entry.name === family.name).length > 1;
      const familyFrame = `${page} [data-figma-family=${q(family.name)}]${duplicateName ? `[data-figma-family-id=${q(family.figmaId)}]` : ''}`;
      (familyIndex === 0 ? groups.firstFamilies : groups.families).push(pair(familyFrame, ref(family.figmaId), [frame, ref(category.figmaId)]));
      if (family.kind === 'artwork') return;
      const identity = `${familyFrame} [data-block="identity"]`;
      const variants = `${familyFrame} [data-block="variants"]`;
      groups.familyColumns.push(pair(identity, ref(family.identity.figmaId), [familyFrame, ref(family.figmaId)]));
      groups.familyColumns.push(pair(variants, ref(family.variantsFigmaId), [familyFrame, ref(family.figmaId)]));
      const identityTexts = childrenOf(family.identity.figmaId);
      ['identity-name', 'identity-lines'].forEach((block, index) => {
        if (identityTexts[index]) groups.identityText.push(pair(`${identity} [data-block=${q(block)}]`, ref(identityTexts[index].id), [identity, ref(family.identity.figmaId)]));
      });
      const cardText = (card) => {
        const cardFrame = `${page} [data-figma-card=${q(card.id)}]`;
        for (const block of ['title', 'readout', 'status', 'source']) {
          const key = `${card.id}\u0000${block}`;
          if (paintException.has(key) && outOfStep.has(key)) throw new Error(`${card.id} ${block} is both a paint exception and out of step with its row`);
          const group = paintException.has(key) ? groups.cardTextPaint : outOfStep.has(key) ? groups.cardTextRow : groups.cardText;
          if (card.blocks[block]) group.push(pair(`${cardFrame} [data-block=${q(block)}]`, ref(card.blocks[block].figmaId), [cardFrame, ref(card.figmaId)]));
        }
        return cardFrame;
      };
      const inVariants = [variants, ref(family.variantsFigmaId)];
      let lineIndex = 0;
      let labelIndex = 0;
      let blockIndex = 0;
      const growth = tier === 'tier-2' ? alignedFamilyGrowth(snapshot, family) : [];
      for (const [itemIndex, item] of family.items.entries()) {
        // done-proof pairs accept selectors, not numeric offsets. This zero-size
        // scope has the variants origin plus the accumulated snapshot row growth.
        const shiftedVariants = growth[itemIndex]?.before
          ? [`${variants} [data-figma-growth-scope="${itemIndex}"]`, ref(family.variantsFigmaId)] : inVariants;
        if (item.kind === 'card') {
          cardText(item.card);
          groups.itemCards.push(pair(`${variants} > [data-figma-card=${q(item.card.id)}]`, ref(item.card.figmaId), shiftedVariants));
          continue;
        }
        if (item.kind === 'label') {
          labelIndex++;
          groups.labels.push(pair(`${variants} > [data-figma-label="${labelIndex}"]`, ref(item.figmaId), shiftedVariants));
          continue;
        }
        if (item.kind === 'block') {
          blockIndex++;
          const blockFrame = `${variants} > [data-figma-block="${blockIndex}"]`;
          groups.blocks.push(pair(blockFrame, ref(item.figmaId), shiftedVariants));
          item.texts.forEach((block, textIndex) => groups.blockText.push(pair(
            `${blockFrame} [data-block="block-text-${textIndex + 1}"]`, ref(block.figmaId), [blockFrame, ref(item.figmaId)],
          )));
          continue;
        }
        const lineFrame = `${variants} [data-line="${++lineIndex}"]`;
        (lineIndex === 1 ? groups.firstLines : groups.lines).push(pair(lineFrame, ref(item.figmaId), shiftedVariants));
        markOutOfStep(item.cards);
        item.cards.forEach((card, slotIndex) => {
          groups.slots.push(pair(`${lineFrame} [data-slot="${slotIndex + 1}"]`, ref(card.figmaId), [lineFrame, ref(item.figmaId)]));
          const cardFrame = cardText(card);
          if (card.blocks.specimen) {
            const bed = `${cardFrame} [data-block="specimen"]`;
            (outOfStep.has(`${card.id}\u0000specimen`) ? groups.specimensRow : groups.specimens).push(pair(bed, ref(card.blocks.specimen.figmaId), [cardFrame, ref(card.figmaId)]));
            const [markFigma] = childrenOf(card.blocks.specimen.figmaId);
            if (drawnFamilies.has(family.name) && markFigma && markFigma.t !== 'TEXT') {
              groups.marks.push(pair(`${bed} [data-specimen-mark]`, ref(markFigma.id), [bed, ref(card.blocks.specimen.figmaId)]));
            }
          }
        });
      }
    });
  }

  const check = (id, category, claim, pairs, properties) => ({ id: `${tier}-${id}`, claim, author: 'human', category, type: 'matches_reference', pairs, properties });
  const checks = [
    check('guide', 'typography', 'The review guide text sits and reads as in Figma', groups.guide, text),
    check('column-tops', 'geometry', 'Each column starts where Figma starts it, relative to the review guide', groups.columnTops, ['x', 'y', 'width']),
    check('categories', 'shape', 'Every category frame has Figma\'s column, width, fill and corners', groups.categories, ['x', 'width', 'background-color', ...radii]),
    check('category-text', 'typography', 'Category heading, description and status line match Figma', groups.categoryText, text),
    check('first-families', 'spacing', 'The first family sits where Figma puts it inside its category', groups.firstFamilies, ['x', 'y', 'width']),
    check('families', 'spacing', 'Every later family has Figma\'s x and width inside its category', groups.families, ['x', 'width']),
    check('family-columns', 'geometry', 'Identity column and variants column match Figma inside each family', groups.familyColumns, ['x', 'y', 'width']),
    check('identity-text', 'typography', 'Family name and identity lines match Figma', groups.identityText, text),
    check('first-lines', 'spacing', 'The first variant line of each family sits where Figma puts it', groups.firstLines, ['x', 'y', 'width']),
    check('lines', 'spacing', 'Every later variant line has Figma\'s x and width', groups.lines, tier === 'tier-2' ? ['x', 'y', 'width'] : ['x', 'width']),
    check('slots', 'geometry', 'Every card slot has Figma\'s position and width inside its line', groups.slots, ['x', 'y', 'width']),
    check('item-cards', 'geometry', 'Every standalone card has Figma\'s position and width inside variants', groups.itemCards, ['x', 'y', 'width']),
    check('labels', 'typography', 'Variant section labels sit and read as in Figma', groups.labels, text),
    check('blocks', 'geometry', 'Review and artwork blocks have Figma\'s x and width inside variants', groups.blocks, ['x', 'width']),
    check('block-text', 'typography', 'Review and artwork block text sits and reads as in Figma', groups.blockText, text),
    check('card-text', 'typography', 'Title, readout, status and source blocks match Figma inside each card', groups.cardText, text),
    check('card-text-paint-exceptions', 'typography', 'Blocks whose Figma paint is a recorded Figma defect match Figma in everything but colour', groups.cardTextPaint, text.filter((property) => property !== 'color')),
    check('card-text-row-aligned', 'typography', 'Blocks Figma leaves above their row\'s common top match Figma in everything but that top', groups.cardTextRow, minus(text, ['y'])),
    check('specimens', 'shape', 'Every specimen bed has Figma\'s place, size, fill and corners inside its card', groups.specimens, ['x', 'y', 'width', 'height', 'background-color', ...radii]),
    check('specimens-row-aligned', 'shape', 'Beds Figma leaves out of step with their row match Figma in place, width, fill and corners', groups.specimensRow, minus(['x', 'y', 'width', 'height', 'background-color', ...radii], ['y', 'height'])),
    check('marks', 'color', 'Specimens that draw their value match Figma\'s drawing', groups.marks, ['x', 'y', 'width', 'height', 'background-color', ...radii]),
  ].filter((entry) => entry.pairs.length);
  const figmaCards = manifest.categories.flatMap((category) => category.families).flatMap((family) => family.items ?? [])
    .flatMap((item) => item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : []);
  const [firstCard] = figmaCards;
  const collapsed = firstCard && ['evidence', 'construction', 'used-by', 'former'].find((role) => firstCard.blocks[role]);
  const interaction = collapsed ? [{
    id: `${tier}-expand`, claim: 'A card\'s collapsed provenance opens on click', author: 'human', category: 'interaction', type: 'click_then',
    click: `${page} [data-figma-card=${q(firstCard.id)}] [data-block="details"] summary`,
    expect: { selector: `${page} [data-figma-card=${q(firstCard.id)}] [data-block="details"][open] [data-block="${collapsed}"]` },
  }] : [];
  const all = [...checks, ...interaction];
  const ids = (category) => all.filter((entry) => entry.category === category).map((entry) => entry.id);
  const coverage = Object.fromEntries(['geometry', 'shape', 'spacing', 'typography', 'color', 'motion', 'interaction', 'function'].map((category) => [category,
    ids(category).length ? { checks: ids(category) } : { not_applicable: category === 'motion'
      ? 'The clean pages are static; canvas wheel, pan and zoom are proven by viewer-canvas.check.mjs.'
      : 'Contents links and tab routing are proven by viewer-browser.check.mjs on the same build.' }]));
  const pairsCount = all.reduce((sum, entry) => sum + (entry.pairs?.length ?? 0), 0);
  return {
    checks: { item: `figma-parity-${tier}`, target: { url: targetUrl }, reference: { url: referenceUrl, label: `Figma ${manifest.page.name} (generated from snapshot)`, source: 'figma' },
      coverage, checks: all },
    counts: { pairs: pairsCount, slots: groups.slots.length + groups.itemCards.length, cards: figmaCards.length },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tier = 'tier-0', targetUrl, referenceUrl, out] = process.argv.slice(2);
  if (!targetUrl || !referenceUrl || !out) {
    process.stderr.write('usage: node scripts/figma-reference/checks.mjs <tier> <viewer url with #tier hash> <reference url> <out.json>\n');
    process.exit(2);
  }
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const { readFile } = await import('node:fs/promises');
  const snapshot = JSON.parse(await readFile(path.join(root, 'viewer/figma', `${tier}.json`), 'utf8'));
  const paintFile = path.join(root, 'viewer/figma', `${tier}.paint-exceptions.json`);
  const paintExceptions = existsSync(paintFile) ? JSON.parse(await readFile(paintFile, 'utf8')).entries : [];
  const { checks, counts } = await tierChecks(tier, { targetUrl, referenceUrl, snapshot, paintExceptions });
  if (counts.slots !== counts.cards) throw new Error(`slot pairs ${counts.slots} differ from Figma cards ${counts.cards}`);
  await writeFile(out, `${JSON.stringify(checks, null, 2)}\n`);
  process.stdout.write(`${checks.checks.length} checks, ${counts.pairs} pairs, ${counts.slots} slots = ${counts.cards} Figma cards\n`);
}
