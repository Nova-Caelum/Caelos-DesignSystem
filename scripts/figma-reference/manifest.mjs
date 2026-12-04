// Derives the layout manifest for one tier from its Figma snapshot (viewer/figma/<tier>.json).
// The manifest carries only what the catalog cannot supply: which categories exist, their
// names, descriptions and status lines, their column and order on the canvas, which family
// sits in which category, the identity text of each family, and the order of the cards with
// the strings Figma prints on them. Geometry is not copied: the viewer's CSS produces it and
// done-proof compares it against the reference page.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

function tree(snapshot) {
  const { nodes } = snapshot;
  const children = nodes.map(() => []);
  nodes.forEach((node, index) => { if (node.parent >= 0) children[node.parent].push(index); });
  return { nodes, children };
}

// Card blocks by role. The four upper blocks are identified by Figma's text style; the
// provenance blocks by the words they start with.
export function blockRole(node) {
  if (node.t !== 'TEXT') return /^Specimen \//u.test(node.n) ? 'specimen' : undefined;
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
    const [identityIndex, variantsIndex] = children[familyIndex];
    const identityTexts = children[identityIndex].map((child) => nodes[child]).filter((kid) => kid.t === 'TEXT');
    const lines = children[variantsIndex].map((lineIndex) => children[lineIndex].map((cardIndex) => card(cardIndex)));
    return {
      figmaId: node.id,
      name: node.n.replace(/^Family \/ /u, ''),
      identity: { figmaId: nodes[identityIndex].id, name: identityTexts[0]?.s, lines: identityTexts.slice(1).map((text) => text.s) },
      variantsFigmaId: nodes[variantsIndex].id,
      lines: lines.map((cards, lineIndex) => ({ figmaId: nodes[children[variantsIndex][lineIndex]].id, cards })),
    };
  }

  function card(cardIndex) {
    const node = nodes[cardIndex];
    const blocks = {};
    const other = [];
    for (const child of children[cardIndex]) {
      const kid = nodes[child];
      const role = blockRole(kid);
      if (role && !blocks[role]) blocks[role] = { figmaId: kid.id, ...(kid.t === 'TEXT' ? { text: kid.s } : {}) };
      else other.push({ figmaId: kid.id, type: kid.t, name: kid.n, ...(kid.t === 'TEXT' ? { text: kid.s } : {}) });
    }
    return { figmaId: node.id, key: node.n.replace(/^Variant \/ /u, ''), blocks, ...(other.length ? { other } : {}) };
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
