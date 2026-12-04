// Derives the layout manifest for one tier from its Figma snapshot (viewer/figma/<tier>.json).
// The manifest carries only what the catalog cannot supply: which categories exist, their
// names, descriptions and status lines, their column and order on the canvas, which family
// sits in which category, the identity text of each family, and the order of the cards with
// the strings Figma prints on them. Geometry is not copied: the viewer's CSS produces it and
// done-proof compares it against the reference page.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

const catalogPaths = new Set();
for (const file of (await readdir(path.join(root, 'token_catalog'))).filter((name) => /^0.*\.tokens\.json$/u.test(name))) {
  const document = JSON.parse(await readFile(path.join(root, 'token_catalog', file), 'utf8'));
  (function visit(value, segments) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if (segments.length && (Object.hasOwn(value, '$value') || value.$extensions)) catalogPaths.add(segments.join('.'));
    for (const key of Object.keys(value).filter((key) => !key.startsWith('$'))) visit(value[key], [...segments, key]);
  })(document, []);
}

function tree(snapshot) {
  const { nodes } = snapshot;
  const children = nodes.map(() => []);
  nodes.forEach((node, index) => { if (node.parent >= 0) children[node.parent].push(index); });
  return { nodes, children };
}

// Card blocks by role. The four upper blocks are identified by Figma's text style; the
// provenance blocks by the words they start with.
export function blockRole(node) {
  if (node.t !== 'TEXT') {
    if (/^Density labels$/u.test(node.n)) return 'density-labels';
    if (/paired specimen/iu.test(node.n)) return 'pair';
    return /^Specimen \//u.test(node.n) ? 'specimen' : undefined;
  }
  if (/^Figma ·|^Catalog ·/u.test(node.s)) return 'source';
  if (/^Evidence ·/u.test(node.s)) return 'evidence';
  if (/^Used by/u.test(node.s)) return 'used-by';
  if (/^Former names/u.test(node.s)) return 'former';
  if (/^(State )?[Cc]onstruction/u.test(node.s)) return 'construction';
  const [segment] = node.seg ?? [];
  if (!segment) return undefined;
  if (/SemiBold|Semi Bold/u.test(segment.st) && segment.sz === 12) return 'status';
  if (/Medium/u.test(segment.st) && segment.sz === 14) return 'title';
  if (/Medium/u.test(segment.st) && (segment.sz === 22 || segment.sz === 16)) return 'readout';
  return undefined;
}

export function layoutManifest(snapshot) {
  const { nodes, children } = tree(snapshot);
  const cardIds = new Map();
  const tops = nodes.map((node, index) => ({ node, index })).filter(({ node }) => node.parent === -1);
  const categoryTops = tops.filter(({ node }) => /^Category \//u.test(node.n));
  const columns = [...new Set(categoryTops.map(({ node }) => node.box[0]))].sort((left, right) => left - right);
  const byColumn = ({ node: { box: [leftX, leftY] } }, { node: { box: [rightX, rightY] } }) => leftX - rightX || leftY - rightY;
  const categories = categoryTops.sort(byColumn).map(({ node, index }) => {
    const kids = children[index].map((child) => nodes[child]);
    const texts = kids.filter((kid) => kid.t === 'TEXT');
    const familyIndexes = children[index].filter((child) => /^Family \//u.test(nodes[child].n));
    return {
      figmaId: node.id,
      name: node.n.replace(/^Category \/ /u, ''),
      column: columns.indexOf(node.box[0]),
      width: node.box[2],
      heading: texts[0]?.s,
      description: texts[1]?.s,
      status: texts[2]?.s,
      families: familyIndexes.map((familyIndex) => family(familyIndex)),
    };
  });

  function family(familyIndex) {
    const node = nodes[familyIndex];
    const familyName = node.n.replace(/^Family \/ /u, '');
    const [identityIndex, variantsIndex] = children[familyIndex];
    const standard = nodes[identityIndex]?.t === 'FRAME' && nodes[identityIndex]?.n === 'Identity and construction'
      && nodes[variantsIndex]?.t === 'FRAME';
    if (!standard) {
      return {
        figmaId: node.id,
        name: familyName,
        kind: 'artwork',
        width: node.box[2],
        height: node.box[3],
      };
    }
    const identityTexts = children[identityIndex].map((child) => nodes[child]).filter((kid) => kid.t === 'TEXT');
    let label;
    const items = children[variantsIndex].map((itemIndex) => {
      const item = nodes[itemIndex];
      const itemChildren = children[itemIndex].map((child) => nodes[child]);
      if (item.t === 'FRAME' && itemChildren.length && itemChildren.every((child) => child.t === 'FRAME')
          && itemChildren.some((child) => /^(?:Variant|Open) \/ /u.test(child.n))) {
        return { kind: 'line', figmaId: item.id, cards: children[itemIndex].map((cardIndex) => card(cardIndex, familyName, label)) };
      }
      if (item.t === 'FRAME' && /^Variant \/ /u.test(item.n)) {
        return { kind: 'card', card: card(itemIndex, familyName, label) };
      }
      if (item.t === 'TEXT') {
        label = item.s;
        return { kind: 'label', figmaId: item.id, text: item.s };
      }
      if (item.t === 'FRAME') {
        return {
          kind: 'block', figmaId: item.id, name: item.n,
          texts: children[itemIndex].map((child) => nodes[child]).filter((child) => child.t === 'TEXT').map((text) => ({ figmaId: text.id, text: text.s })),
        };
      }
      throw new Error(`${snapshot.page.name}: ${familyName} has unclassified Variants child ${item.t} ${JSON.stringify(item.n)}`);
    });
    const lines = items.filter((item) => item.kind === 'line');
    return {
      figmaId: node.id,
      name: familyName,
      identity: { figmaId: nodes[identityIndex].id, name: identityTexts[0]?.s, lines: identityTexts.slice(1).map((text) => text.s) },
      variantsFigmaId: nodes[variantsIndex].id,
      lines,
      kind: 'standard',
      items,
    };
  }

  function card(cardIndex, familyName, label) {
    const node = nodes[cardIndex];
    const blocks = {};
    const other = [];
    for (const child of children[cardIndex]) {
      const kid = nodes[child];
      const role = blockRole(kid);
      if (role && !blocks[role]) blocks[role] = { figmaId: kid.id, ...(kid.t === 'TEXT' ? { text: kid.s } : {}) };
      else other.push({ figmaId: kid.id, type: kid.t, name: kid.n, ...(kid.t === 'TEXT' ? { text: kid.s } : {}) });
    }
    const key = node.n.replace(/^(?:Variant|Open) \/ /u, '');
    const sourcePath = blocks.source?.text?.match(/(?:^|\n)Catalog · ([^\n]+)/u)?.[1].trim();
    const cardPath = sourcePath ?? (catalogPaths.has(key) ? key : null);
    if (cardPath && !catalogPaths.has(cardPath)) {
      throw new Error(`${snapshot.page.name}: ${node.n} catalog path does not resolve: ${cardPath}`);
    }
    const id = cardPath ?? `${familyName} / ${label ? `${label} / ` : ''}${key}`;
    if (cardIds.has(id)) throw new Error(`${snapshot.page.name}: duplicate card id ${id} (${cardIds.get(id)} and ${node.id})`);
    cardIds.set(id, node.id);
    return { figmaId: node.id, key, path: cardPath, id, blocks, ...(other.length ? { other } : {}) };
  }

  return {
    file: snapshot.file,
    page: { id: snapshot.page.id, name: snapshot.page.name, background: snapshot.page.bg?.[0] },
    columns: columns.length,
    categories,
    pageItems: tops.filter(({ node }) => !/^Category \//u.test(node.n)).map(({ node }) => ({ figmaId: node.id, type: node.t, name: node.n })),
  };
}

export async function readManifest(tier) {
  return layoutManifest(JSON.parse(await readFile(path.join(root, 'viewer/figma', `${tier}.json`), 'utf8')));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await readManifest(process.argv[2] ?? 'tier-0'), null, 2)}\n`);
}
