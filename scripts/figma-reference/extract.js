// Read-only Figma plugin code. Walks one clean page and returns its visible nodes
// in document order, a byte-bounded chunk at a time. Never writes to the file.
// Called as: <this file> + `return JSON.stringify(await extractChunk(PAGE_ID, START, BUDGET));`
function hex(color) {
  const part = (value) => Math.round(value * 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

async function variableName(paint) {
  const alias = paint.boundVariables && paint.boundVariables.color;
  if (!alias) return undefined;
  const variable = await figma.variables.getVariableByIdAsync(alias.id);
  return variable ? variable.name : undefined;
}

async function paints(list) {
  if (!Array.isArray(list)) return undefined;
  const out = [];
  for (const paint of list) {
    if (paint.visible === false) continue;
    if (paint.type === 'SOLID') {
      const entry = { k: 'solid', c: hex(paint.color) };
      if (paint.opacity !== undefined && paint.opacity !== 1) entry.o = +paint.opacity.toFixed(4);
      const name = await variableName(paint);
      if (name) entry.v = name;
      out.push(entry);
    } else if (paint.type.startsWith('GRADIENT')) {
      out.push({ k: paint.type.toLowerCase(), stops: paint.gradientStops.map((stop) => [hex(stop.color), +stop.color.a.toFixed(4), +stop.position.toFixed(4)]) });
    } else out.push({ k: paint.type.toLowerCase() });
  }
  return out.length ? out : undefined;
}

function round(value) { return Math.round(value * 1000) / 1000; }

async function record(node, parentIndex, pageX, pageY) {
  const transform = node.absoluteTransform;
  const entry = {
    id: node.id, p: parentIndex, t: node.type, n: node.name,
    x: round(transform[0][2] - pageX), y: round(transform[1][2] - pageY), w: round(node.width), h: round(node.height),
  };
  if (Math.abs(transform[0][1]) > 1e-6) entry.rot = round(Math.atan2(transform[1][0], transform[0][0]) * 180 / Math.PI);
  if ('opacity' in node && node.opacity !== 1) entry.op = round(node.opacity);
  if ('fills' in node && node.fills !== figma.mixed && node.type !== 'TEXT') { const fill = await paints(node.fills); if (fill) entry.fill = fill; }
  if ('strokes' in node) {
    const stroke = await paints(node.strokes);
    if (stroke) { entry.stroke = stroke; entry.sw = node.strokeWeight === figma.mixed ? 'mixed' : node.strokeWeight; entry.sa = node.strokeAlign; }
  }
  if ('cornerRadius' in node) {
    if (node.cornerRadius === figma.mixed) entry.r = [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius];
    else if (node.cornerRadius) entry.r = node.cornerRadius;
  }
  if ('layoutMode' in node && node.layoutMode !== 'NONE') {
    entry.L = { m: node.layoutMode[0], pt: node.paddingTop, pr: node.paddingRight, pb: node.paddingBottom, pl: node.paddingLeft,
      g: node.itemSpacing, wrap: node.layoutWrap === 'WRAP' ? node.counterAxisSpacing : undefined,
      pa: node.primaryAxisAlignItems, ca: node.counterAxisAlignItems, ps: node.primaryAxisSizingMode, cs: node.counterAxisSizingMode };
  }
  if ('clipsContent' in node && node.clipsContent) entry.clip = true;
  if ('effects' in node && node.effects.length) entry.fx = node.effects.filter((effect) => effect.visible !== false).map((effect) => effect.type);
  if (node.type === 'INSTANCE') {
    const main = await node.getMainComponentAsync();
    if (main) entry.main = main.parent && main.parent.type === 'COMPONENT_SET' ? `${main.parent.name} / ${main.name}` : main.name;
  }
  if (node.type === 'TEXT') {
    entry.s = node.characters;
    entry.ta = node.textAlignHorizontal;
    entry.ar = node.textAutoResize;
    entry.seg = [];
    for (const segment of node.getStyledTextSegments(['fontName', 'fontSize', 'lineHeight', 'letterSpacing', 'textCase', 'fills'])) {
      const fill = await paints(segment.fills);
      entry.seg.push({ a: segment.start, b: segment.end, f: segment.fontName.family, st: segment.fontName.style, sz: segment.fontSize,
        lh: segment.lineHeight.unit === 'AUTO' ? 'auto' : segment.lineHeight.unit === 'PIXELS' ? segment.lineHeight.value : `${segment.lineHeight.value}%`,
        ls: segment.letterSpacing.unit === 'PIXELS' ? segment.letterSpacing.value : `${segment.letterSpacing.value}%`,
        tc: segment.textCase, fill });
    }
  }
  return entry;
}

async function extractChunk(pageId, start, budget) {
  const page = await figma.getNodeByIdAsync(pageId);
  await figma.setCurrentPageAsync(page);
  const order = [];
  const walk = (node, parentIndex) => {
    for (const child of node.children) {
      if (child.visible === false) continue;
      const index = order.length;
      order.push([child, parentIndex]);
      if ('children' in child) walk(child, index);
    }
  };
  walk(page, -1);
  const records = [];
  let bytes = 0;
  let index = start;
  for (; index < order.length; index += 1) {
    const [node, parentIndex] = order[index];
    const entry = await record(node, parentIndex, 0, 0);
    const size = JSON.stringify(entry).length;
    if (records.length && bytes + size > budget) break;
    records.push(entry);
    bytes += size;
  }
  return { page: { id: page.id, name: page.name, bg: page.backgrounds.map((paint) => hex(paint.color)) }, total: order.length, start, next: index, records };
}
