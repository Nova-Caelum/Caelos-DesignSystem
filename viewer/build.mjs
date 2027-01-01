#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { materialRecipe, materialPreset, cloudStyle } from '../src/material-preset.mjs';
import { controlPreset, tonalButtonInkRecipe } from '../src/tier-3/control-preset.mjs';
import { recipeCss } from './recipe-css.mjs';
import { alignedFamilyGrowth, controlsSectionRole } from '../scripts/figma-reference/checks.mjs';
import { readManifest } from '../scripts/figma-reference/manifest.mjs';
import { writeReferences } from '../scripts/figma-reference/generate.mjs';
import { cardsPage, liveCard, readCards } from './cards.mjs';

const reducedTransparency = '@media (prefers-reduced-transparency: reduce)';
const textures = Object.entries(materialRecipe.variants.texture).filter(([key]) => !['auto', 'cloud'].includes(key));
const cloud = cloudStyle('cloud');
const cloudHover = Object.keys(cloud).find((key) => key.startsWith('&:hover'));
const cloudFocus = Object.keys(cloud).find((key) => key.startsWith('&:focus-within'));
const tonalEngaged = Object.keys(tonalButtonInkRecipe.base).find((key) => key.startsWith('&:is(:hover, :focus-visible)'));
// A study holds a selected state; pointer movement must not change its comparison.
const restingDeclarations = (recipe) => Object.fromEntries(Object.entries(recipe).filter(([key]) => !key.startsWith('&:') || key.startsWith('&::')));

function assembledCss() {
  return [
    ...[materialPreset, controlPreset].flatMap((preset) => Object.entries(preset.globalCss ?? {}).map(([selector, recipe]) => recipeCss(selector, recipe))),
    recipeCss('.assembled-material', materialRecipe.base),
    recipeCss('.assembled-material', materialRecipe.variants.layer.elevated),
    ...textures.flatMap(([texture, recipe]) => [
      recipeCss(`.assembled-material[data-texture="${texture}"]`, recipe),
      ...(recipe[reducedTransparency] ? [recipeCss(`.assembled-material[data-texture="${texture}"][data-reduced]`, recipe[reducedTransparency])] : []),
    ]),
    recipeCss('.assembled-cloud', restingDeclarations(cloud)),
    recipeCss('.assembled-cloud[data-state="hover"]', cloud[cloudHover]),
    recipeCss('.assembled-cloud[data-state="focus"]', cloud[cloudFocus]),
    recipeCss('.assembled-focus', restingDeclarations(tonalButtonInkRecipe.base)),
    recipeCss('.assembled-focus[data-state="focus"]', tonalButtonInkRecipe.base[tonalEngaged]),
  ].join('\n');
}

function assembledCards(kind) {
  if (kind === 'material') return textures.flatMap(([texture, recipe]) => [false, ...(recipe[reducedTransparency] ? [true] : [])].map((reduced) => ({
    title: `${texture[0].toUpperCase()}${texture.slice(1)}${reduced ? ' · Reduced' : ''}`,
    kind, texture, reduced, recipe: 'materialRecipe', variant: `texture: ${texture}${reduced ? ' · Reduced' : ''}`,
    ...(reduced ? { selector: reducedTransparency } : {}),
  })));
  if (kind === 'cloud') return ['rest', 'hover', 'focus'].map((state) => ({
    title: state[0].toUpperCase() + state.slice(1), kind, state, recipe: "cloudStyle('cloud')", variant: state,
    ...(state === 'rest' ? {} : { selector: state === 'hover' ? cloudHover : cloudFocus }),
  }));
  return ['rest', 'focus'].map((state) => ({
    title: `${state[0].toUpperCase()}${state.slice(1)} study`, kind, state, recipe: 'tonalButtonInkRecipe', variant: state,
    ...(state === 'focus' ? { selector: tonalEngaged } : {}),
  }));
}

const variableReads = (value) => [...value.matchAll(/var\(\s*(--[\w-]+)/gu)].map(([, name]) => name);

function constructionVariables(css, specimen) {
  const attributes = {
    'data-texture': specimen.texture,
    'data-state': specimen.state,
    ...(specimen.reduced ? { 'data-reduced': '' } : {}),
  };
  const declarations = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
    const applies = selectors.split(',').some((selector) => {
      const plain = selector.trim().replace(/::before$/u, '');
      const match = /^\.([\w-]+)(.*)$/u.exec(plain);
      if (match?.[1] !== `assembled-${specimen.kind}`) return false;
      const conditions = [...match[2].matchAll(/\[([\w-]+)(?:=(?:"([^"]*)"|([^\]\s]+)))?\]/gu)];
      if (!conditions.every(([, name, quoted, unquoted]) => attributes[name] !== undefined
        && (quoted === undefined && unquoted === undefined || attributes[name] === (quoted ?? unquoted)))) return false;
      if (match[2].replace(/\[[^\]]+\]/gu, '') !== '') throw new Error(`Unsupported construction selector: ${selector}`);
      return true;
    });
    if (applies) for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      declarations.push({ property: declaration.slice(0, colon).trim(), reads: variableReads(declaration.slice(colon + 1)) });
    }
  }
  // Layer recipes also emit auto-finish definitions. Follow only definitions
  // read by the specimen, so an explicit Plain finish does not inherit Glass.
  const needed = new Set(declarations.filter(({ property }) => !property.startsWith('--')).flatMap(({ reads }) => reads));
  for (const variable of needed) {
    for (const { property, reads } of declarations) if (property === variable) reads.forEach((name) => needed.add(name));
  }
  return [...new Set(declarations.filter(({ property }) => !property.startsWith('--') || needed.has(property)).flatMap(({ reads }) => reads))];
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromViewer = createRequire(import.meta.url);
const { build } = requireFromViewer('esbuild');
const dependencyPaths = [path.join(root, 'node_modules'), ...(process.env.NODE_PATH?.split(path.delimiter).filter(Boolean) ?? [])];

function argumentsFor(argv) {
  const result = {
    catalog: path.join(root, 'token_catalog'),
    generated: path.join(root, 'generated/components'),
    out: path.join(root, 'viewer/dist'),
    now: new Date().toISOString(),
    candidate: false,
    firstCommit: false,
  };
  const names = new Set(['catalog', 'generated', 'out', 'now', 'repository']);
  const ignoredCatalogCheckNames = new Set(['base', 'git-root']);
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]?.replace(/^--/u, '');
    if (name === 'candidate' && argv[index + 1] !== undefined) {
      result.candidate = true;
      continue;
    }
    if (name === 'base' && argv[index + 1] === 'none') result.firstCommit = true;
    if (ignoredCatalogCheckNames.has(name) && argv[index + 1] !== undefined) continue;
    if (!names.has(name) || argv[index + 1] === undefined) throw new Error(`Unknown or incomplete argument: ${argv[index]}`);
    result[name] = name === 'now' || name === 'repository' ? argv[index + 1] : path.resolve(argv[index + 1]);
  }
  return result;
}

function command(...args) {
  return execFileSync('git', args, {
    cwd: process.env.CAELOS_CATALOG_GIT_ROOT || root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

function optionalCommand(...args) {
  try {
    return command(...args);
  } catch {
    return undefined;
  }
}

function githubRepository(remote) {
  const normalized = remote
    .replace(/^git@github\.com:/u, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//u, 'https://github.com/')
    .replace(/\.git$/u, '');
  return normalized.startsWith('https://github.com/') ? normalized : undefined;
}

function componentName(value) {
  const words = value.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').split(/[^A-Za-z0-9]+/u).filter(Boolean);
  const name = words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
  return /^\d/u.test(name) ? `Component${name}` : name;
}

function titleFromFile(file) {
  return file.replace(/\.tokens\.json$/u, '').replace(/^\d+-/u, '').replaceAll('-', ' ');
}

function jsonPathLines(source) {
  const lines = new Map();
  let index = 0;
  let line = 1;

  function advance() {
    if (source[index] === '\n') line += 1;
    index += 1;
  }

  function skipWhitespace() {
    while (/\s/u.test(source[index] ?? '')) advance();
  }

  function parseString() {
    const start = index;
    const keyLine = line;
    if (source[index] !== '"') throw new Error(`Expected a JSON string at line ${line}`);
    advance();
    let escaped = false;
    while (index < source.length) {
      if (escaped) {
        escaped = false;
        advance();
      } else if (source[index] === '\\') {
        escaped = true;
        advance();
      } else if (source[index] === '"') {
        advance();
        return { keyLine, value: JSON.parse(source.slice(start, index)) };
      } else {
        advance();
      }
    }
    throw new Error(`Unterminated JSON string at line ${keyLine}`);
  }

  function parseValue(pathSegments) {
    skipWhitespace();
    if (source[index] === '{') {
      advance();
      skipWhitespace();
      while (source[index] !== '}') {
        const key = parseString();
        const nextPath = [...pathSegments, key.value];
        lines.set(JSON.stringify(nextPath), key.keyLine);
        skipWhitespace();
        if (source[index] !== ':') throw new Error(`Expected a colon at line ${line}`);
        advance();
        parseValue(nextPath);
        skipWhitespace();
        if (source[index] === ',') {
          advance();
          skipWhitespace();
        } else if (source[index] !== '}') {
          throw new Error(`Expected a comma or closing brace at line ${line}`);
        }
      }
      advance();
      return;
    }
    if (source[index] === '[') {
      advance();
      skipWhitespace();
      while (source[index] !== ']') {
        parseValue(pathSegments);
        skipWhitespace();
        if (source[index] === ',') {
          advance();
          skipWhitespace();
        } else if (source[index] !== ']') {
          throw new Error(`Expected a comma or closing bracket at line ${line}`);
        }
      }
      advance();
      return;
    }
    if (source[index] === '"') {
      parseString();
      return;
    }
    while (index < source.length && !/[\s,}\]]/u.test(source[index])) advance();
  }

  parseValue([]);
  return lines;
}

function lineOf(pathLines, pathSegments) {
  const line = pathLines.get(JSON.stringify(pathSegments));
  if (line === undefined) throw new Error(`Cannot locate JSON path ${pathSegments.join('.')}`);
  return line;
}

function tokensIn(node, prefix, tier, file, pathLines, sourceUrl) {
  const tokens = [];
  function visit(value, segments, inheritedLifecycle) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const extension = value.$extensions?.['app.caelos'];
    const lifecycle = extension?.lifecycle ?? inheritedLifecycle;
    if (Object.hasOwn(value, '$value')) {
      const tokenPath = segments.join('.');
      const line = lineOf(pathLines, segments);
      tokens.push({
        path: tokenPath,
        value: typeof value.$value === 'string' ? value.$value : JSON.stringify(value.$value),
        tier,
        lifecycle: lifecycle ?? 'not-recorded',
        ...(extension?.family ? { family: extension.family } : {}),
        ...(extension?.displayName ? { displayName: extension.displayName } : {}),
        ...(extension?.afterColor ? { afterColor: extension.afterColor } : {}),
        ...(extension?.status ? { status: extension.status } : {}),
        ...(extension?.decision ? { decision: extension.decision } : {}),
        ...(extension?.evidence ? { evidence: extension.evidence } : {}),
        ...(extension?.decisions ? { decisions: extension.decisions } : {}),
        ...(extension?.note ? { note: extension.note } : {}),
        ...(extension?.figmaName ? { figmaName: extension.figmaName } : {}),
        ...(extension?.formerPaths ? { formerPaths: extension.formerPaths } : {}),
        source: `${file}:L${line}`,
        href: `${sourceUrl}#L${line}`,
        ...(typeof value.$type === 'string' ? { type: value.$type } : {}),
      });
      return;
    }
    for (const key of Object.keys(value).filter((key) => !key.startsWith('$'))) visit(value[key], [...segments, key], lifecycle);
  }
  visit(node, prefix);
  return tokens;
}

function lifecycleEvidence(value, drafts = []) {
  if (!value || typeof value !== 'object') return drafts;
  const extension = value.$extensions?.['app.caelos'];
  if (extension?.lifecycle === 'draft') drafts.push(extension.draftedAt);
  for (const child of Object.values(value)) lifecycleEvidence(child, drafts);
  return drafts;
}

function familyLifecycle(familyNode) {
  const ownLifecycle = familyNode.$extensions?.['app.caelos']?.lifecycle;
  if (typeof ownLifecycle === 'string' && ownLifecycle.length > 0) return ownLifecycle;

  const tokenLifecycles = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    if (Object.hasOwn(value, '$value')) {
      const lifecycle = value.$extensions?.['app.caelos']?.lifecycle;
      if (typeof lifecycle === 'string' && lifecycle.length > 0) tokenLifecycles.add(lifecycle);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (!key.startsWith('$')) visit(child);
    }
  }
  visit(familyNode);

  if (tokenLifecycles.size === 1) return tokenLifecycles.values().next().value;
  return tokenLifecycles.size > 1 ? 'mixed' : 'not-recorded';
}

async function generatorResult(options) {
  const run = spawnSync(process.execPath, [
    path.join(root, 'scripts/generate-components.mjs'),
    '--catalog', options.catalog,
    '--templates', path.join(root, 'templates'),
    '--out', options.generated,
    '--job', 'viewer-build',
  ], { cwd: root, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr || 'Component generator failed');
  return JSON.parse(run.stdout);
}

function catalogEntries(node) {
  return Object.entries(node).filter(([key, value]) => !key.startsWith('$') && value && typeof value === 'object');
}

function addCard(family, state, card) {
  if (Object.hasOwn(family.cards, state)) throw new Error(`Duplicate card ${family.path}/${state}`);
  family.states.push(state);
  family.cards[state] = card;
}

function tokenCard(token, tokenIndex) {
  let target = token;
  const visited = new Set();
  while (/^\{[^{}]+\}$/u.test(target.value)) {
    const nextPath = target.value.slice(1, -1);
    if (visited.has(nextPath)) throw new Error(`Cyclic token alias: ${token.path}`);
    visited.add(nextPath);
    const next = tokenIndex.get(nextPath);
    if (!next) break;
    target = next;
  }
  return {
    specimen: {
      path: target.path,
      type: target.type,
      rawValue: (() => { try { return JSON.parse(target.value); } catch { return target.value; } })(),
      ...(target.path.split('.').includes('spring') ? { spring: Object.fromEntries(
        ['stiffness', 'damping', 'mass'].map((parameter) => [parameter,
          Number(tokenIndex.get(`${target.path.split('.').slice(0, -1).join('.')}.${parameter}`)?.value)]),
      ) } : {}),
    },
    tokens: [token], source: token.source, sourceHref: token.href, sourcePath: token.path,
    lifecycle: token.lifecycle,
    ...(token.type === 'color' && token.displayName ? { title: token.displayName } : {}),
    ...(token.tier === 0 && target.path !== token.path ? { alias: target.path } : {}),
  };
}

function numericTokenValue(token) {
  let value;
  try { value = JSON.parse(token.value); } catch { value = token.value; }
  if (token.type === 'dimension' || token.type === 'duration') value = value?.value;
  return typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN;
}

function rawTokenValue(token) {
  try { return JSON.parse(token.value); } catch { return token.value; }
}

function figmaReadout(token) {
  const value = rawTokenValue(token);
  if (token.type === 'color') return `Approved palette — ${value.hex}`;
  if (token.type === 'dimension' || token.type === 'duration') return `${value.value} ${value.unit}`;
  if (token.type === 'cubicBezier') return `cubic-bezier\n${value.join(', ')}`;
  if (token.path.startsWith('base.opacity.')) return `${Number((Number(value) * 100).toFixed(4))}%`;
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function figmaGuide(snapshot) {
  const guideIndex = snapshot.nodes.findIndex((node) => node.parent === -1 && /Review guide/u.test(node.n));
  if (guideIndex === -1) return undefined;
  const guide = snapshot.nodes.filter((node) => node.parent === guideIndex && node.t === 'TEXT').map((node) => ({
    text: node.s,
    size: node.seg?.[0]?.sz,
    tone: node.seg?.[0]?.fill?.[0]?.v === 'color/text-supporting' ? 'supporting' : 'primary',
  }));
  if (guide.length !== 3 || guide.some(({ size }) => !Number.isFinite(size))) throw new Error('Figma review guide has an unsupported text structure');
  return guide;
}

function figmaCardLayout(snapshotById, card) {
  const specimenReference = card.blocks.specimen ?? card.blocks.pair ?? card.other?.find(({ name }) => name === 'Specimen');
  const specimen = snapshotById.get(specimenReference?.figmaId);
  const source = snapshotById.get(card.blocks.source?.figmaId);
  return {
    hasReadout: Boolean(card.blocks.readout),
    hasSpecimen: Boolean(specimenReference),
    ...(specimen?.box?.[3] && specimen.box[3] !== 72 ? { specimenHeight: specimen.box[3] } : {}),
    ...(source?.box?.[3] ? { sourceLines: Math.round(source.box[3] / 16) } : {}),
  };
}

// A pixel length expressed only as a sum of base tokens, so it survives the tier-drift gate
// and never hard-codes a raw number. Greedy over size then space then the smallest step.
function tokenSum(pixels) {
  const sizes = [240];
  const spaces = [30, 27, 24, 21, 19, 18, 16, 15, 14, 13, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  const terms = [];
  let remaining = Math.round(pixels);
  for (const value of sizes) while (remaining >= value) { remaining -= value; terms.push(`var(--base-size-px-${value})`); }
  for (const value of spaces) while (remaining >= value) { remaining -= value; terms.push(`var(--base-space-px-${value})`); }
  while (remaining > 0) { remaining -= 1; terms.push('var(--base-border-px-1)'); }
  if (!terms.length) terms.push('var(--base-space-px-0)');
  return `calc(${terms.join(' + ')})`;
}

async function figmaTierZero(file, tokens, tokenIndex, usedBy) {
  const manifest = await readManifest('tier-0');
  const snapshot = JSON.parse(await readFile(path.join(root, 'viewer/figma/tier-0.json'), 'utf8'));
  const familyPathOf = (family) => `base.${family.name.replaceAll(' / ', '.')}`;
  const guide = figmaGuide(snapshot);
  const definitions = manifest.categories.flatMap((category) => category.families.map((family) => ({
    category, family, path: familyPathOf(family),
  })));
  const membership = new Map(definitions.map((definition) => [definition.path, []]));
  for (const token of tokens) {
    const definition = definitions.filter(({ path: familyPath }) => token.path === familyPath || token.path.startsWith(`${familyPath}.`))
      .sort((left, right) => right.path.length - left.path.length)[0];
    if (!definition) throw new Error(`Tier 0 token has no Figma family: ${token.path}`);
    membership.get(definition.path).push(token);
  }
  const categories = manifest.categories.map((category) => ({
    name: category.name,
    figma: { name: category.name, column: category.column, heading: category.heading, description: category.description, status: category.status },
    families: category.families.map((manifestFamily) => {
      const familyPath = familyPathOf(manifestFamily);
      const members = membership.get(familyPath);
      const figmaOrder = manifestFamily.lines.flatMap((line) => line.cards.map((card) => card.key));
      const ordered = figmaOrder.map((key) => tokenIndex.get(key));
      if (ordered.some((token) => !token)) throw new Error(`${manifestFamily.name}: Figma card is absent from the catalog`);
      const extras = members.filter((token) => !figmaOrder.includes(token.path))
        .sort((left, right) => numericTokenValue(left) - numericTokenValue(right));
      for (const token of extras) {
        // A palette ink belongs beside its named swatch on the clean page.
        if (familyPath === 'base.color' && token.type === 'color' && token.afterColor) {
          const sibling = ordered.findIndex(({ path }) => path === token.afterColor);
          if (!figmaOrder.includes(token.afterColor) || token.path !== `${token.afterColor}-ink`) {
            throw new Error(`${token.path}: missing matching Figma color ${token.afterColor}`);
          }
          ordered.splice(sibling + 1, 0, token);
          continue;
        }
        const numeric = numericTokenValue(token);
        if (!Number.isFinite(numeric)) throw new Error(`${token.path}: catalog-only entry without a numeric value has no slot rule`);
        const before = ordered.findIndex((candidate) => numericTokenValue(candidate) > numeric);
        ordered.splice(before < 0 ? ordered.length : before, 0, token);
      }
      const cards = Object.create(null);
      for (const token of ordered) {
        const formerPaths = (Array.isArray(token.formerPaths) ? token.formerPaths : [token.formerPaths]).filter(Boolean);
        const hasFormerPath = formerPaths.some((former) => former !== token.path);
        const card = tokenCard(token, tokenIndex);
        cards[token.path] = { ...card, figma: {
          path: token.path,
          family: manifestFamily.name,
          title: token.displayName ?? token.path.split('.').at(-1),
          readout: figmaReadout(token),
          // Figma sets colour readouts at 16 and every other family's at 22.
          readoutSize: token.type === 'color' ? 16 : 22,
          status: String(token.status ?? '').toUpperCase(),
          source: `Figma · ${token.figmaName}\nCatalog · ${token.path}`,
          ...(token.decision ? { evidence: `Evidence · ${token.decision}` } : {}),
          ...(usedBy.get(token.path)?.length ? { usedBy: `Used by\n${usedBy.get(token.path).join('\n')}` } : {}),
          ...(hasFormerPath ? { former: `Former names\n${formerPaths.join('\n')}` } : {}),
        } };
      }
      const count = ordered.length;
      const [, ...identityRest] = manifestFamily.identity.lines[0].split('\n');
      const lines = Array.from({ length: Math.ceil(count / 5) }, (_, index) => ordered.slice(index * 5, index * 5 + 5).map((token) => token.path));
      return {
        path: familyPath,
        title: manifestFamily.identity.name,
        lifecycle: new Set(ordered.map((token) => token.lifecycle)).size === 1 ? ordered[0].lifecycle : 'mixed',
        states: ordered.map((token) => token.path), cards, recipe: '{}', incomplete: false,
        figma: {
          name: manifestFamily.name,
          identityName: manifestFamily.identity.name,
          identityLines: [`${count} variant${count === 1 ? '' : 's'}`, ...identityRest].join('\n'),
          lines,
        },
      };
    }),
  }));
  guide[1].text = guide[1].text.replace(/^\d+ raw values · \d+ families · \d+ categories/u, `${tokens.length} raw values · ${definitions.length} families · ${categories.length} categories`);
  return { file, id: `tier-${file.replace(/[^a-z0-9]+/giu, '-')}`, title: titleFromFile(file), categories,
    figma: { page: manifest.page.id, guide, columns: manifest.columns } };
}

function resolvedToken(token, tokenIndex) {
  let current = token;
  const chain = [];
  const seen = new Set();
  while (current) {
    const match = /^\{([A-Za-z0-9_.-]+)\}$/u.exec(current.value);
    if (!match || seen.has(match[1])) break;
    seen.add(match[1]);
    chain.push(match[1]);
    current = tokenIndex.get(match[1]);
  }
  return { target: current ?? token, chain };
}

function tierOneReadout(token, tokenIndex) {
  const { target } = resolvedToken(token, tokenIndex);
  const value = rawTokenValue(target);
  if (token.type === 'color' || target.type === 'color') return value.hex;
  if (token.type === 'dimension' || token.type === 'duration' || target.type === 'dimension' || target.type === 'duration') {
    return `${value.value} ${value.unit}${/diameter/iu.test(token.note ?? '') ? ' diameter' : ''}`;
  }
  if (token.path.includes('.opacity') || token.path.endsWith('-alpha') || target.path.startsWith('base.opacity.')
    || token.path.endsWith('.saturation') || token.path.endsWith('.artwork-coverage')) return `${Number((Number(value) * 100).toFixed(4))}%`;
  if (token.type === 'cubicBezier' || target.type === 'cubicBezier') return `cubic-bezier\n${value.join(', ')}`;
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function tierOneFigmaCard(token, manifestFamily, tokenIndex, usedBy, id = token.path) {
  const { target, chain } = resolvedToken(token, tokenIndex);
  const formerPaths = (Array.isArray(token.formerPaths) ? token.formerPaths : [token.formerPaths]).filter(Boolean);
  const hasFormerPath = formerPaths.some((former) => former !== token.path);
  return {
    path: id, family: manifestFamily,
    title: token.displayName ?? (target.displayName ? `${target.displayName} · ${token.path.split('.').at(-1)}` : token.path.split('.').at(-1)),
    readout: tierOneReadout(token, tokenIndex), readoutSize: 22,
    status: String(token.status ?? '').toUpperCase(),
    source: `Figma · ${token.figmaName ?? token.path.replaceAll('.', '/')}\nCatalog · ${token.path}`,
    ...(chain.length ? { construction: `Construction\n${chain.map((path, index) => `${index ? '↓ ' : ''}${path}`).join('\n')}` } : {}),
    evidence: `Evidence · ${token.decision ?? token.note ?? 'No decision reference recorded'}`,
    ...(usedBy.get(token.path)?.length ? { usedBy: `Used by\n${usedBy.get(token.path).join('\n')}` } : {}),
    ...(hasFormerPath ? { former: `Former names\n${formerPaths.join('\n')}` } : {}),
  };
}

function tierTwoConstructionToken(reference, tokenIndex) {
  const match = /^(font-family|font-size|line-height|font-weight|spacing|height|radius)\/(.+)$/u.exec(reference);
  if (!match) return undefined;
  const fontFamilyReference = ['font', 'family'].join('-');
  const prefix = {
    [fontFamilyReference]: 'primitives.shared.typography.family.',
    'font-size': 'primitives.shared.typography.size.',
    'line-height': 'primitives.shared.typography.line.',
    'font-weight': 'base.type.weight.',
    spacing: 'base.space.', height: 'base.size.', radius: 'base.radius.',
  }[match[1]];
  const expected = match[2].replace(/px$/u, '');
  return [...tokenIndex.values()].find((candidate) => candidate.path.startsWith(prefix)
    && (match[1] === 'font-family'
      ? candidate.path.endsWith(`.${expected}`)
      : tierOneReadout(candidate, tokenIndex).replace(/ px$/u, '') === expected));
}

function tierTwoConstructionChoices(document, tokenIndex) {
  const result = new Map();
  for (const familyName of ['button', 'chip', 'badge']) {
    const extension = document.controls.shared[familyName].$extensions['app.caelos'];
    for (const field of ['construction', 'shapeRadii']) for (const [slot, reference] of Object.entries(extension[field] ?? {})) {
      const token = tierTwoConstructionToken(reference, tokenIndex);
      if (!token) continue;
      if (!result.has(token.path)) result.set(token.path, { title: reference.split('/').at(-1), reference, usedBy: [] });
      result.get(token.path).usedBy.push(`${familyName[0].toUpperCase()}${familyName.slice(1)} · ${slot}`);
    }
  }
  return result;
}

function tierTwoConstructionReadout(token, tokenIndex) {
  const { target } = resolvedToken(token, tokenIndex);
  const value = rawTokenValue(target);
  if (token.type === 'color' || target.type === 'color') return value.hex;
  if (token.type === 'dimension' || token.type === 'duration' || target.type === 'dimension' || target.type === 'duration') return `${value.value} ${value.unit}`;
  return Array.isArray(value) ? value.join(', ') : String(value);
}

function tierTwoFigmaCard(token, manifestFamily, tokenIndex, usedBy, id = token.path, document) {
  const { target } = resolvedToken(token, tokenIndex);
  const alias = /^\{([A-Za-z0-9_.-]+)\}$/u.exec(token.value)?.[1];
  const constructionToken = token.tier === 2 && alias ? tokenIndex.get(alias) ?? token : token;
  const constructionName = constructionToken.figmaName ?? constructionToken.path.replaceAll('.', '/');
  const constructionChoice = document ? tierTwoConstructionChoices(document, tokenIndex).get(token.path) : undefined;
  const formerPaths = (Array.isArray(token.formerPaths) ? token.formerPaths : [token.formerPaths]).filter(Boolean);
  const hasFormerPath = formerPaths.some((former) => former !== token.path);
  const evidence = token.decision ?? token.evidence
    ?? (Array.isArray(token.decisions) && token.decisions.length ? token.decisions.join(', ') : undefined)
    ?? (token.tier < 2 ? 'Existing lower-tier token; shared selection consolidation approved by Daniel' : token.note)
    ?? 'No decision reference recorded';
  return {
    path: id, family: manifestFamily,
    title: constructionChoice?.title ?? token.displayName ?? (target.displayName ? `${target.displayName} · ${token.path.split('.').at(-1)}` : token.path.split('.').at(-1)),
    readout: tierOneReadout(token, tokenIndex), readoutSize: 22,
    status: String(token.status ?? '').toUpperCase(),
    source: `Figma · ${token.figmaName ?? token.path.replaceAll('.', '/')}\nCatalog · ${token.path}`,
    construction: `Construction\n${constructionName} · ${tierTwoConstructionReadout(constructionToken, tokenIndex)} · T${constructionToken.tier}`,
    evidence: `Evidence · ${evidence}`,
    ...(usedBy.get(token.path)?.length ? { usedBy: `Used by\n${usedBy.get(token.path).join('\n')}` } : {}),
    ...(hasFormerPath ? { former: `Former names\n${formerPaths.join('\n')}` } : {}),
    panda: (() => {
      const variable = `--caelos-material-${token.path.replace(/^controls\.shared\.input\.(?:cloud\.)?/u, 'field-').replaceAll('.', '-')}`;
      return `Panda · ${Object.values(controlPreset.globalCss).some((variables) => Object.hasOwn(variables, variable)) ? `var(${variable})` : 'No standalone token export'}`;
    })(),
    ...(constructionChoice ? { sharedChoice: `Shared choice · ${constructionChoice.reference}` } : {}),
    description: document && token.path.split('.').reduce((node, segment) => node?.[segment], document)?.$description,
  };
}

function tierTwoRecordFigmaCard(record, manifestFamily, id = record.path) {
  const status = String(record.extension?.status ?? 'not recorded').toUpperCase();
  const construction = typeof record.extension?.note === 'string' && /lower-tier tokens/iu.test(record.extension.note)
    ? record.extension.note : 'Lower-tier recipe mapping is still open.';
  return {
    path: id, family: manifestFamily, title: record.path, readout: status, readoutSize: 22,
    status, source: '',
    description: record.node.$description,
    variants: `Variants and states\n${Object.entries(record.extension?.variants ?? {}).map(([axis, values]) => `${axis} · ${values.join(', ')}`).join('\n')}\n${(record.extension?.states ?? []).join(', ')}`,
    construction: `Construction · ${construction}\nPanda · ${record.recipe ?? 'No complete recipe export'}`,
  };
}

function snapshotFigmaCard(card, family) {
  const text = (role) => card.blocks[role]?.text;
  return {
    path: card.id, family, title: text('title') ?? card.key, readout: text('readout') ?? '', readoutSize: 22,
    status: text('status') ?? '', source: text('source') ?? '',
    ...(text('construction') ? { construction: text('construction') } : {}),
    ...(text('evidence') ? { evidence: text('evidence') } : {}),
    ...(text('used-by') ? { usedBy: text('used-by') } : {}),
    ...(text('former') ? { former: text('former') } : {}),
  };
}

const itemCards = (items) => (items ?? []).flatMap((item) => item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : []);

const laterTierConfigs = {
  'tier-1': {
    label: 'Tier 1',
    tier: 'tier-1',
    supportedVariantsGaps: [12, 28],
    excludedExtraPrefixes: ['primitives.shared.canvas.', 'primitives.shared.menuFeather.'],
    catalogOnlyFamilies: [
      { category: 'Typography', name: 'typography / weight and ink', prefix: 'primitives.shared.typography',
        paths: ['primitives.shared.typography.weight.reading', 'primitives.shared.typography.weight.mobile-title',
          'primitives.shared.typography.weight.mobile-secondary', 'primitives.shared.typography.on-attention-alpha'] },
      { category: 'Surfaces', name: 'canvas', prefix: 'primitives.shared.canvas' },
      { category: 'Materials', name: 'menuFeather', prefix: 'primitives.shared.menuFeather' },
    ],
    glossaryFamilies: [
      { category: 'Icons', path: 'primitives.shared.icon.text-only' },
      { category: 'Icons', path: 'primitives.shared.icon.status-references' },
    ],
    specialSource({ family, card, glyphs, assembled }) {
      if (family.name === 'Glyph / Default + Comfortable') return glyphs.get(card.key.replace(/^Glyph=/u, ''));
      if (family.name === 'Interaction states') return assembled.find(({ card: candidate }) => candidate.assembled?.kind === 'focus'
        && candidate.assembled.state === (card.key.startsWith('Focus') ? 'focus' : 'rest'));
      if (family.name.startsWith('Surface finish /')) {
        const reduced = /Reduced/u.test(card.key);
        const texture = family.name.endsWith('Plain') ? 'plain' : family.name.endsWith('Graph') ? 'graph' : family.name.endsWith('Glass') ? 'glass' : 'sage';
        return assembled.find(({ card: candidate }) => candidate.assembled?.kind === 'material'
          && candidate.assembled.texture === texture && Boolean(candidate.assembled.reduced) === reduced);
      }
      if (family.name === 'Cloud states' && !/Composer/u.test(card.key)) {
        const state = card.key.match(/State=(Rest|Hover|Focus)/u)?.[1].toLowerCase();
        return assembled.find(({ card: candidate }) => candidate.assembled?.kind === 'cloud' && candidate.assembled.state === state);
      }
      return undefined;
    },
    specimenFor({ family, card }) {
      if (family.name === 'Fade orientation') return { kind: 'separator', axis: /Vertical/u.test(card.key) ? 'vertical' : 'horizontal' };
      if (family.name.startsWith('Relationships /')) return { kind: 'relationship', relationship: family.name.split(' / ').at(-1).toLowerCase(), setting: card.key.match(/Setting=([^,]+)/u)?.[1].toLowerCase() };
      if (family.name === 'Surface layers') return { kind: 'surface-layer', layer: card.key.match(/Layer=(.+)$/u)?.[1] };
      return { kind: 'gap' };
    },
  },
  'tier-2': {
    label: 'Tier 2',
    tier: 'tier-2',
    controlsLayout: true,
    supportedVariantsGaps: [12],
    excludedExtraPrefixes: [],
    familyIds: true,
    catalogOnlyFamilies: [
      { category: 'Buttons', name: 'button', prefix: 'controls.shared.button' },
      { category: 'Chips', name: 'chip', prefix: 'controls.shared.chip' },
      { category: 'Badges', name: 'badge', prefix: 'controls.shared.badge' },
      { category: 'Indicators', name: 'nova-horizonloader', prefix: 'controls.shared.nova-horizonloader' },
    ],
    glossaryFamilies: [],
    tokenFigmaCard: tierTwoFigmaCard,
    recordFigmaCard: tierTwoRecordFigmaCard,
    recordRecipe(extension) {
      if (extension?.inventoryName !== 'input') return undefined;
      const recipeName = 'fieldSurface';
      const recipe = controlPreset.theme.extend.recipes[recipeName];
      if (!recipe) return undefined;
      const selectors = Object.keys(recipe.base ?? {});
      const states = [selectors.some((selector) => selector.includes(':hover')) ? 'hover' : undefined,
        selectors.some((selector) => selector.includes(':focus')) ? 'focus' : undefined].filter(Boolean);
      return `${recipeName}() · ${['cloud', ...states].join(', ')}; complete input recipe remains open`;
    },
    additionalUsedBy(document, tokenIndex) {
      return new Map([...tierTwoConstructionChoices(document, tokenIndex)].map(([path, choice]) => [path, choice.usedBy]));
    },
    specimenFor() { return { kind: 'gap' }; },
  },
};

async function figmaLaterTier(tierData, tokens, tokenIndex, usedBy, config, catalogSource) {
  const manifest = await readManifest(config.tier);
  const snapshot = JSON.parse(await readFile(path.join(root, `viewer/figma/${config.tier}.json`), 'utf8'));
  const guide = figmaGuide(snapshot);
  const snapshotById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  const genericFamilies = tierData.categories.flatMap((category) => category.families);
  const genericCards = genericFamilies.flatMap((family) => family.states.map((state) => ({ family, state, card: family.cards[state] })));
  const byPath = new Map(genericCards.filter(({ card }) => card.sourcePath).map((entry) => [entry.card.sourcePath, entry]));
  const glyphs = new Map(genericCards.filter(({ card }) => card.glyph).map((entry) => [entry.card.glyph.name, entry]));
  // Catalog replacements keep the existing shared card and its gallery position.
  const replacements = new Map([...glyphs.values()].filter(({ card }) => card.glyph.replacesGlyph)
    .map(({ card }) => [card.glyph.replacesGlyph, card.glyph]));
  for (const category of manifest.categories) for (const family of category.families) {
    if (family.name !== 'Glyph / Default + Comfortable') continue;
    for (const card of itemCards(family.items)) {
      const replacement = replacements.get(card.key.replace(/^Glyph=/u, ''));
      if (!replacement) continue;
      card.key = `Glyph=${replacement.name}`;
      card.blocks = { ...card.blocks, title: { ...card.blocks.title, text: card.key },
        'used-by': { text: `Used by\n${replacement.action}\nComfortable control recipes` } };
    }
  }
  const assembled = genericCards.filter(({ card }) => card.assembled);
  const manifestPaths = new Set(manifest.categories.flatMap((category) => category.families.flatMap((family) =>
    itemCards(family.items).map((card) => card.path).filter(Boolean))));
  const tokenByPath = new Map(tokens.map((token) => [token.path, token]));
  const cardUsedBy = config.additionalUsedBy?.(catalogSource.document, tokenIndex) ?? usedBy;
  const records = new Map();
  for (const [rootName, rootNode] of catalogEntries(catalogSource.document)) {
    for (const [categoryName, categoryNode] of catalogEntries(rootNode)) {
      for (const [recordName, recordNode] of catalogEntries(categoryNode)) {
        const recordPath = `${rootName}.${categoryName}.${recordName}`;
        const extension = recordNode.$extensions?.['app.caelos'];
        const line = lineOf(catalogSource.pathLines, [rootName, categoryName, recordName]);
        records.set(recordPath, {
          path: recordPath, node: recordNode, extension,
          recipe: config.recordRecipe?.(extension),
          card: {
            tokens: tokens.filter((token) => token.path === recordPath || token.path.startsWith(`${recordPath}.`)),
            source: `${catalogSource.file}:L${line}`, sourceHref: `${catalogSource.sourceUrl}#L${line}`,
            sourcePath: recordPath, lifecycle: familyLifecycle(recordNode),
            record: {
              description: recordNode.$description, status: extension?.status ?? 'not recorded', slots: extension?.slots,
              variants: extension?.variants, states: extension?.states, incomplete: extension === undefined,
            },
          },
        });
      }
    }
  }

  const baseCard = (source) => source ? { ...source.card } : {
    tokens: [], source: `viewer/figma/${config.tier}.json`, sourceHref: '', sourcePath: '', lifecycle: 'not-recorded',
  };
  function buttonPreview(family, card) {
    if (!config.controlsLayout) return undefined;
    const variant = /^(Primary|Tonal|Text) \/ Motion=Normal$/u.exec(family.name)?.[1].toLowerCase();
    const state = /(?:^|, )State=([^,]+)/u.exec(card.key)?.[1].toLowerCase();
    const record = records.get('controls.shared.button');
    if (!variant || !record?.extension?.variants?.variant?.includes(variant)
      || !record.extension.states.includes(state)) return undefined;
    return { variant, state };
  }
  function specialSource(family, card) {
    const preview = buttonPreview(family, card);
    if (preview) {
      const source = genericCards.find(({ family, state }) => family.path === 'controls.shared.button' && state === preview.state && family.componentName);
      if (!source) throw new Error(`Missing generated Button state: ${preview.state}`);
      const props = { ...source.card.props, label: family.name.split(' / ')[0], variant: preview.variant };
      return { ...source, card: { ...source.card, tokens: [], props } };
    }
    return config.specialSource?.({ family, card, glyphs, assembled });
  }
  function specimenFor(family, card) {
    return config.specimenFor?.({ family, card }) ?? { kind: 'gap' };
  }
  // A catalog-only card in a Figma family takes the anatomy (readout, specimen bed) of the
  // family's first Figma card, so every row of the family stays uniform.
  function familyAnatomy(manifestFamily) {
    return itemCards(manifestFamily.items)[0];
  }
  function controlsAnatomy(manifestCard, formatted) {
    if (!config.controlsLayout) return {};
    const parent = snapshot.nodes.findIndex((node) => node.id === manifestCard.figmaId);
    const roles = new Map(Object.entries(manifestCard.blocks).map(([role, block]) => [block.figmaId, role]));
    const fields = { 'used-by': 'usedBy', 'shared-choice': 'sharedChoice' };
    const blocks = snapshot.nodes.filter((node) => node.parent === parent).map((node) => {
      const role = controlsSectionRole(node, roles);
      const text = manifestCard.path ? formatted[fields[role] ?? role] : node.s;
      if (node.t === 'TEXT' && typeof text !== 'string') throw new Error(`Missing catalog formatter field ${role}: ${manifestCard.path}`);
      return { role, ...(node.t === 'TEXT' ? { text, size: node.seg?.[0]?.sz } : {}),
        ...(role === 'density-labels' ? { labels: snapshot.nodes.filter((child) => child.parent === snapshot.nodes.indexOf(node)).map((child) => child.s) } : {}) };
    });
    return { blocks };
  }
  function makeCard(manifestFamily, manifestCard) {
    if (manifestCard.path) {
      const genericSource = byPath.get(manifestCard.path);
      const token = tokenIndex.get(manifestCard.path);
      const record = records.get(manifestCard.path);
      const source = genericSource ?? (token ? { card: tokenCard(token, tokenIndex) } : record ? { card: record.card } : undefined);
      if (!source) throw new Error(`${config.label} Figma card has no catalog entry: ${manifestCard.path}`);
      const card = baseCard(source);
      // Each token has one inventory card on the board. Record disclosures only list
      // members without their own card, including cards added from the catalog.
      if (record && !token) card.tokens = card.tokens.filter((member) =>
        !manifestPaths.has(member.path) && !tokenByPath.has(member.path));
      const formatter = token ? (config.tokenFigmaCard ?? tierOneFigmaCard) : config.recordFigmaCard;
      card.figma = { ...(token ? formatter(token, manifestFamily.name, tokenIndex, cardUsedBy, manifestCard.id, catalogSource.document)
        : formatter ? formatter(record, manifestFamily.name, manifestCard.id) : {
          path: manifestCard.id, family: manifestFamily.name, title: manifestCard.path.split('.').at(-1), readout: '', readoutSize: 22,
          status: 'OPEN · INVENTORY STATUS', source: `Catalog · ${manifestCard.path}`,
        }), ...figmaCardLayout(snapshotById, manifestCard.catalogOnly ? familyAnatomy(manifestFamily) : manifestCard) };
      Object.assign(card.figma, controlsAnatomy(manifestCard.catalogOnly ? familyAnatomy(manifestFamily) : manifestCard, card.figma));
      if (record && !genericSource?.family.componentName) card.figmaSpecimen = { kind: 'gap' };
      return card;
    }
    const source = specialSource(manifestFamily, manifestCard);
    return { ...baseCard(source), figma: { ...snapshotFigmaCard(manifestCard, manifestFamily.name),
      ...figmaCardLayout(snapshotById, manifestCard.catalogOnly ? familyAnatomy(manifestFamily) : manifestCard),
      ...controlsAnatomy(manifestCard, snapshotFigmaCard(manifestCard, manifestFamily.name)) },
    ...(!source ? { figmaSpecimen: specimenFor(manifestFamily, manifestCard) } : {}) };
  }
  function appendCards(items, extras) {
    if (!extras.length) return items;
    const result = [...items];
    const last = result.at(-1);
    let pending = extras;
    if (last?.kind === 'line' && last.cards.length < 5) {
      const available = 5 - last.cards.length;
      result[result.length - 1] = { ...last, cards: [...last.cards, ...extras.slice(0, available)] };
      pending = extras.slice(available);
    }
    while (pending.length) { result.push({ kind: 'line', cards: pending.slice(0, 5) }); pending = pending.slice(5); }
    return result;
  }
  const claimedExtras = new Set();
  function extraTokensFor(family) {
    const paths = itemCards(family.items).map((card) => card.path).filter((value) => value && tokenByPath.has(value));
    if (!paths.length) return [];
    const segments = paths.map((value) => value.split('.'));
    const prefix = segments[0].slice(0, -1);
    while (prefix.length && !segments.every((parts) => prefix.every((part, index) => parts[index] === part))) prefix.pop();
    return tokens.filter((token) => !manifestPaths.has(token.path) && !claimedExtras.has(token.path)
      && token.path.startsWith(`${prefix.join('.')}.`)
      && !config.excludedExtraPrefixes.some((excluded) => token.path.startsWith(excluded))).map((token) => {
        claimedExtras.add(token.path);
        return { id: token.path, key: token.path.split('.').at(-1), path: token.path, blocks: {}, catalogOnly: true };
      });
  }
  function glyphFamilyItems(manifestFamily) {
    if (manifestFamily.name !== 'Glyph / Default + Comfortable') return manifestFamily.items;
    const cards = [...itemCards(manifestFamily.items)];
    for (const { card: { glyph } } of glyphs.values()) {
      if (!glyph.profileSources || cards.some((card) => card.key === `Glyph=${glyph.name}`)) continue;
      const anchor = glyph.afterGlyph
        ? cards.findIndex((card) => card.key === `Glyph=${glyph.afterGlyph}`) : cards.length - 1;
      if (glyph.afterGlyph && anchor < 0) throw new Error(`Missing sibling ${glyph.afterGlyph} for ${glyph.name}`);
      const key = `Glyph=${glyph.name}`;
      cards.splice(anchor + 1, 0, { id: `${manifestFamily.name} / ${key}`, key, catalogOnly: true,
        blocks: { title: { text: key }, status: { text: 'CATALOG GLOSSARY' } } });
    }
    return appendCards([], cards);
  }
  function standardFamily(manifestFamily) {
    const extras = extraTokensFor(manifestFamily);
    const items = appendCards(glyphFamilyItems(manifestFamily).map((item) => item.kind === 'line'
      ? { ...item, cards: item.cards.map((card) => ({ manifest: card, state: card.id })) }
      : item.kind === 'card' ? { ...item, card: { manifest: item.card, state: item.card.id } }
        : item.kind === 'block' ? {
          ...item,
          inset: snapshotById.get(item.figmaId)?.L?.pad?.[0] === 24 ? 'standard' : undefined,
        } : item),
    extras.map((card) => ({ manifest: card, state: card.id })));
    if (config.controlsLayout) alignedFamilyGrowth(snapshot, manifestFamily).forEach((geometry, index) => {
      if (geometry.before) items[index].proofShift = geometry.before;
    });
    const cardEntries = itemCards(items);
    const cards = Object.fromEntries(cardEntries.map(({ manifest: card, state }) => [state, makeCard(manifestFamily, card)]));
    if (config.controlsLayout) for (const item of items) {
      const entries = item.kind === 'line' ? item.cards : item.kind === 'card' ? [item.card] : [];
      // Merge snapshot anatomy orders, preserving every observed precedence. Missing
      // sections occupy an empty track; their presence never changes another card's order.
      const orders = entries.map(({ state }) => cards[state].figma.blocks?.map(({ role }) => role)
        .filter((role) => role !== 'title' && role !== 'readout')).filter(Boolean);
      const pending = [...new Set(orders.flat())];
      const sections = [];
      while (pending.length) {
        const index = pending.findIndex((role) => orders.every((order) =>
          !order.includes(role) || order.slice(0, order.indexOf(role)).every((before) => sections.includes(before))));
        if (index < 0) throw new Error(`Conflicting snapshot section order: ${manifestFamily.name}`);
        sections.push(...pending.splice(index, 1));
      }
      for (const { state } of entries) if (cards[state].figma.blocks) cards[state].figma.sections = sections;
    }
    const componentNames = new Set(cardEntries.map(({ manifest, state }) => cards[state].props
      ? byPath.get('controls.shared.button').family.componentName : byPath.get(manifest.path)?.family.componentName).filter(Boolean));
    const count = cardEntries.length;
    const [identityCount, ...identityRest] = manifestFamily.identity.lines[0].split('\n');
    const variantsGap = snapshot.nodes.find((node) => node.id === manifestFamily.variantsFigmaId)?.L?.g;
    if (!config.supportedVariantsGaps.includes(variantsGap)) throw new Error(`${config.label} ${manifestFamily.name} has unsupported variants gap: ${variantsGap}`);
    return {
      path: `figma.${config.tier}.${manifestFamily.figmaId}`, title: manifestFamily.identity.name, lifecycle: 'mixed',
      states: cardEntries.map(({ state }) => state), cards, recipe: '{}', incomplete: false,
      ...(componentNames.size === 1 ? { componentName: [...componentNames][0] } : {}),
      figma: { name: manifestFamily.name, ...(config.familyIds ? { id: manifestFamily.figmaId } : {}), kind: 'standard', identityName: manifestFamily.identity.name,
        identityLines: [identityCount.replace(/^\d+/u, String(count)), ...identityRest].join('\n'), items,
        variantsGap: variantsGap === 28 ? 'spacious' : 'standard' },
    };
  }
  function catalogOnlyFamily({ name, prefix, paths }) {
    const members = tokens.filter((token) => token.path.startsWith(`${prefix}.`) && (!paths || paths.includes(token.path)));
    members.forEach((token) => claimedExtras.add(token.path));
    const record = records.get(prefix);
    const recordMembers = record && record.card.tokens.length === 0 ? [record] : [];
    const states = [...members.map((token) => token.path), ...recordMembers.map((entry) => entry.path)];
    const cards = Object.fromEntries([
      ...members.map((token) => [token.path, { ...tokenCard(token, tokenIndex), figma: (config.tokenFigmaCard ?? tierOneFigmaCard)(token, name, tokenIndex, cardUsedBy, token.path, catalogSource.document) }]),
      ...recordMembers.map((entry) => [entry.path, { ...entry.card, figma: { ...config.recordFigmaCard(entry, name), hasReadout: true, hasSpecimen: false }, figmaSpecimen: { kind: 'gap' } }]),
    ]);
    const entries = states.map((state) => ({ state, manifest: { id: state, path: state, key: state.split('.').at(-1), blocks: {}, catalogOnly: true } }));
    return { path: prefix, title: name, lifecycle: 'mixed', states, cards, recipe: '{}', incomplete: false,
      figma: { name, kind: 'standard', identityName: name, identityLines: `${states.length} variants\nCatalog-only family`, items: appendCards([], entries) } };
  }
  const categories = manifest.categories.map((category) => ({
    name: category.name,
    figma: { name: category.name, column: category.column, heading: category.heading, description: category.description, status: category.status },
    families: category.families.map((family) => family.kind === 'artwork'
      ? { path: `figma.${config.tier}.${family.figmaId}`, title: family.name, lifecycle: 'not-recorded', states: [], cards: {}, recipe: '{}', incomplete: false, figma: { name: family.name, ...(config.familyIds ? { id: family.figmaId } : {}), kind: 'artwork', artworkWidth: family.width } }
      : standardFamily(family)),
  }));
  // The icon record's glossary words and status references have no Figma card; they keep the
  // catalog build's cards, laid out as a catalog-only family.
  function glossaryFamily(genericPath) {
    const generic = genericFamilies.find((family) => family.path === genericPath);
    if (!generic) throw new Error(`${config.label} glossary family is missing from the catalog build: ${genericPath}`);
    const recordPath = genericPath.split('.').slice(0, -1).join('.');
    const ids = Object.fromEntries(generic.states.map((state) => [state, `${generic.title} / ${state}`]));
    const cards = Object.fromEntries(generic.states.map((state) => [ids[state], { ...generic.cards[state], figma: {
      path: ids[state], family: generic.title, title: state, readout: '', readoutSize: 22, hasReadout: false, hasSpecimen: true,
      status: 'CATALOG GLOSSARY', source: `Catalog · ${recordPath}`,
    } }]));
    const entries = generic.states.map((state) => ({ state: ids[state], manifest: { id: ids[state], key: state, path: null, blocks: {}, catalogOnly: true } }));
    return { path: genericPath, title: generic.title, lifecycle: 'mixed', states: entries.map(({ state }) => state), cards, recipe: '{}', incomplete: false,
      figma: { name: generic.title, kind: 'standard', identityName: generic.title, identityLines: `${entries.length} variants\nCatalog-only family`, items: appendCards([], entries) } };
  }
  for (const family of config.catalogOnlyFamilies) {
    categories.find(({ name }) => name === family.category).families.push(catalogOnlyFamily(family));
  }
  for (const family of config.glossaryFamilies) {
    categories.find(({ name }) => name === family.category).families.push(glossaryFamily(family.path));
  }
  const unclaimed = tokens.filter((token) => !manifestPaths.has(token.path) && !claimedExtras.has(token.path));
  if (unclaimed.length) throw new Error(`${config.label} tokens have no Figma family: ${unclaimed.map((token) => token.path).join(', ')}`);
  return { ...tierData, categories, figma: {
    page: manifest.page.id, guide, columns: manifest.columns,
    ...(config.controlsLayout ? { controlsLayout: true, columnTops: Array.from({ length: manifest.columns }, (_, column) => {
      const first = manifest.categories.find((category) => category.column === column);
      const origin = manifest.categories.find((category) => category.column === 0);
      return snapshotById.get(first.figmaId).box[1] - snapshotById.get(origin.figmaId).box[1];
    }) } : {}),
  } };
}

// Emit geometry from snapshot-derived catalog data rather than per-node source rules.
function figmaSnapshotCss(catalog) {
  const rules = [];
  for (const tier of catalog.tiers.filter((entry) => entry.figma)) {
    const page = `.tier-page--figma[data-figma-page="${tier.figma.page}"]`;
    tier.figma.columnTops?.forEach((offset, column) => {
      rules.push(`${page} [data-figma-column="${column}"] { margin-block-start: ${tokenSum(offset)}; }`);
    });
    for (const family of tier.categories.flatMap((category) => category.families)) {
      if (family.figma?.artworkWidth !== undefined) rules.push(`${page} [data-artwork-width="${family.figma.artworkWidth}"] { width: ${tokenSum(family.figma.artworkWidth)}; }`);
    }
    if (!tier.figma.controlsLayout) continue;
    const shifts = tier.categories.flatMap((category) => category.families.flatMap((family) =>
      (family.figma?.items ?? []).map((item) => item.proofShift).filter((shift) => shift !== undefined)));
    for (const shift of new Set(shifts)) {
      rules.push(`${page} [data-figma-growth="${shift}"] { inset-block-start: ${tokenSum(shift)}; }`);
    }
    const cards = tier.categories.flatMap((category) => category.families.flatMap((family) => Object.values(family.cards)));
    const capacities = tier.categories.flatMap((category) => category.families.flatMap((family) =>
      (family.figma?.items ?? []).filter((item) => item.kind === 'line').map((item) => item.cards.length)));
    for (const count of new Set(capacities)) {
      rules.push(`${page} .state-cards[data-line-capacity="${count}"] { grid-template-columns: repeat(${count}, ${tokenSum(260)}); }`);
    }
    for (const count of new Set(cards.filter((card) => card.figma?.sections).map((card) => card.figma.sections.length + 1))) {
      rules.push(`${page} .state-cards:has(> .state-card[data-section-count="${count}"]) { grid-template-rows: repeat(${count}, auto); }`);
      rules.push(`${page} .state-card[data-section-count="${count}"] { grid-row: span ${count}; grid-template-rows: subgrid; }`);
    }
    for (const height of new Set(cards.map((card) => card.figma?.specimenHeight).filter(Boolean))) {
      rules.push(`${page} .state-card[data-figma-specimen-height="${height}"] > .live-component { height: ${tokenSum(height)}; min-height: ${tokenSum(height)}; }`);
    }
    for (const lines of new Set(cards.map((card) => card.figma?.sourceLines).filter(Boolean))) {
      rules.push(`${page} .state-card[data-figma-card] > small[data-block="source"][data-source-lines="${lines}"] { height: ${tokenSum(lines * 16)}; }`);
    }
  }
  return rules.join('\n');
}

async function glyphCards(recordPath, extension, tokenIndex, repository, revision) {
  const manifest = JSON.parse(await readFile(path.join(root, 'assets/icons/manifest.json'), 'utf8'))
    .sort((left, right) => left.galleryIndex - right.galleryIndex);
  const glossary = extension.glossary;
  const groups = Object.entries(glossary).filter(([, entries]) => Array.isArray(entries) && entries.some((entry) => entry.glyph));
  const retired = new Set(groups.flatMap(([, entries]) => entries).map((entry) => entry.replacesGlyph).filter(Boolean));
  const extras = [...new Map(groups.flatMap(([, entries]) => entries)
    .filter((entry) => entry.source && !manifest.some(({ glyph }) => glyph === entry.glyph))
    .map((entry) => [entry.glyph, entry])).values()];
  const frameTokens = { default: `${recordPath}.size`, comfortable: 'base.space.px-24' };
  const frameValues = Object.fromEntries(Object.entries(frameTokens).map(([profile, tokenPath]) =>
    [profile, tokenCard(tokenIndex.get(tokenPath), tokenIndex).specimen.rawValue.value]));
  const ordinary = manifest.find(({ glyph }) => !extension.artworkSizing.intrinsicGlyphs.includes(glyph));
  if (frameValues.default !== ordinary.default.frame[0]) {
    throw new Error(`Catalog-against-Figma mismatch: ${recordPath}.size resolves to ${frameValues.default} px; manifest Default frame is ${ordinary.default.frame[0]} px`);
  }
  const coverage = tokenCard(tokenIndex.get(extension.artworkSizing.coverage), tokenIndex).specimen.rawValue;
  const sentenceCase = (key) => key.replace(/([a-z])([A-Z])/gu, '$1 $2').toLowerCase().replace(/^./u, (letter) => letter.toUpperCase());
  return Promise.all([...manifest.filter(({ glyph }) => !retired.has(glyph)), ...extras].map(async (entry) => {
    const inGallery = entry.galleryIndex !== undefined;
    const intrinsic = extension.artworkSizing.intrinsicGlyphs.includes(entry.glyph);
    const profiles = await Promise.all(Object.entries(frameTokens).map(async ([profile, tokenPath]) => {
      const metrics = inGallery ? entry[profile] : undefined;
      const source = entry.profileSources?.[profile] ?? (inGallery ? `assets/icons/${profile}/${entry.glyph}.svg` : entry.source);
      const frameValue = frameValues[profile];
      const frame = metrics?.frame ?? [frameValue, frameValue];
      let markup = (await readFile(path.join(root, source), 'utf8')).trim();
      let art = metrics?.art;
      if (entry.artworkBounds) {
        // Source-coordinate geometry; size and fit still come from the shared tokens.
        const [x, y, width, height] = entry.artworkBounds;
        const [left, top, boxWidth, boxHeight] = /viewBox="([^"]+)"/u.exec(markup)[1].split(/\s+/u).map(Number);
        const scale = coverage * Math.min(boxWidth, boxHeight) / Math.max(width, height);
        const dx = left + boxWidth / 2 - (x + width / 2) * scale;
        const dy = top + boxHeight / 2 - (y + height / 2) * scale;
        markup = markup.replace(/^(<svg\b[^>]*>)([\s\S]*)(<\/svg>)$/u,
          (_, opening, drawing, closing) => `${opening}<g transform="translate(${dx} ${dy}) scale(${scale})">${drawing}</g>${closing}`);
        art = [width * scale * frame[0] / boxWidth, height * scale * frame[1] / boxHeight]
          .map(value => Number(value.toFixed(3)));
      }
      const dimensions = frame.map((extent) => intrinsic || extent !== frameValue
        ? `${extent}px` : `var(--${tokenPath.replaceAll('.', '-')})`);
      return {
        profile, label: sentenceCase(profile), markup,
        inlineSize: dimensions[0], blockSize: dimensions[1], frame, art,
        source, sourceHref: `${repository}/blob/${revision}/${source}`,
        sourceNote: metrics?.sourceNote, strokeNote: metrics?.strokeNote,
        derivedFrom: metrics?.derivedFrom, degrees: extension.artworkSizing.derivedGlyphs[entry.glyph]?.degrees,
      };
    }));
    const meanings = groups.flatMap(([group, entries]) => entries.filter(({ glyph }) => glyph === entry.glyph)
      .map(({ action, meaning }) => `${sentenceCase(group)}: ${action}${meaning ? ` — ${meaning}` : ''}`));
    const harness = glossary.harnesses.some(({ glyph }) => glyph === entry.glyph);
    if (entry.construction) meanings.push(entry.construction);
    const siblings = groups.find(([, entries]) => entries.some(({ glyph }) => glyph === entry.glyph))?.[1];
    const previous = siblings?.[siblings.findIndex(({ glyph }) => glyph === entry.glyph) - 1];
    return { name: entry.glyph, action: entry.action, replacesGlyph: entry.replacesGlyph, profiles, meanings, inGallery, profileSources: entry.profileSources,
      ...(entry.profileSources ? { afterGlyph: previous?.glyph } : {}), harnessStatus: harness ? glossary.harnessStatus : undefined };
  }));
}

async function catalogData(options, generation, files) {
  const revision = optionalCommand('rev-parse', 'HEAD');
  if (!revision) throw new Error("cannot read the build's Git commit for source links");
  const repository = githubRepository(options.repository ?? optionalCommand('config', '--get', 'remote.origin.url') ?? '');
  if (!repository) {
    throw new Error('cannot read a GitHub remote for source links; set remote.origin.url or pass --repository <https://github.com/owner/repo>');
  }
  const gaps = new Map(generation.gaps.map((gap) => [gap.entry, gap.reason]));
  const generated = new Set(generation.generated);
  const cards = readCards(options.catalog, generation.cards);
  const allDrafts = [];
  const tiers = [];

  const documents = await Promise.all(files.map(async (file) => {
    const source = await readFile(path.join(options.catalog, file), 'utf8');
    const document = JSON.parse(source);
    const pathLines = jsonPathLines(source);
    const tier = Number.parseInt(file.slice(0, 2), 10);
    const sourceUrl = `${repository}/blob/${revision}/token_catalog/${file}`;
    const tokens = tokensIn(document, [], tier, file, pathLines, sourceUrl);
    return { file, document, pathLines, tier, sourceUrl, tokens };
  }));
  // Aliases resolve as the published CSS does: through the dark (default) mode. The light file
  // repeats the dark file's paths, so indexing it would let light values overwrite the default.
  const tokenIndex = new Map(documents.filter(({ file }) => !file.endsWith('.light.tokens.json'))
    .flatMap(({ tokens }) => tokens.map((token) => [token.path, token])));
  const usedBy = new Map();
  for (const token of documents.flatMap(({ tokens }) => tokens)) {
    const match = /^\{([^{}]+)\}$/u.exec(token.value);
    if (!match) continue;
    if (!usedBy.has(match[1])) usedBy.set(match[1], new Set());
    usedBy.get(match[1]).add(token.path);
  }
  for (const [target, paths] of usedBy) usedBy.set(target, [...paths].sort());
  const styles = await build({ entryPoints: [path.join(root, 'viewer/src/viewer.css')], bundle: true, write: false });
  const constructionCss = `${styles.outputFiles[0].text}\n${assembledCss()}`;

  for (const { file, document, pathLines, tier, sourceUrl, tokens } of documents) {
    lifecycleEvidence(document, allDrafts);
    if (file === '00-foundations.tokens.json' && options.catalog === path.join(root, 'token_catalog')) {
      tiers.push(await figmaTierZero(file, tokens, tokenIndex, usedBy));
      continue;
    }
    const categories = [];
    for (const [rootName, rootNode] of catalogEntries(document).sort()) {
      for (const [categoryName, categoryNode] of catalogEntries(rootNode).sort()) {
        const categoryPath = `${rootName}.${categoryName}`;
        const families = new Map();
        function familyFor(familyPath, title, node) {
          if (!families.has(familyPath)) families.set(familyPath, {
            path: familyPath, title, states: [], cards: Object.create(null),
            lifecycle: familyLifecycle(node),
            recipe: JSON.stringify({ $description: node.$description, $extensions: node.$extensions }, null, 2),
            incomplete: tier > 0 && node.$extensions?.['app.caelos'] === undefined,
          });
          return families.get(familyPath);
        }
        function addAssembled(kind, title, familyPath, node, card) {
          // Exported recipes bind to this repository's catalog, not a supplied scratch catalog.
          if (options.catalog !== path.join(root, 'token_catalog')) return;
          const family = familyFor(familyPath, title, node);
          family.incomplete = false;
          for (const assembled of assembledCards(kind)) {
            const reads = constructionVariables(constructionCss, assembled);
            addCard(family, assembled.title, { ...card, tokens: [], assembled: { ...assembled, reads } });
          }
        }
        if (tier === 0) {
          for (const token of tokens.filter((token) => token.path.startsWith(`${categoryPath}.`))) {
            const familyPath = token.family ?? categoryPath;
            const family = familyFor(familyPath, familyPath.split('.').slice(1).join('.'), categoryNode);
            const state = token.path.startsWith(`${familyPath}.`) ? token.path.slice(familyPath.length + 1) : token.path;
            addCard(family, state, tokenCard(token, tokenIndex));
          }
          for (const family of families.values()) {
            const numeric = family.states.map((state) => numericTokenValue(family.cards[state].tokens[0]));
            if (numeric.every(Number.isFinite)) {
              const values = new Map(family.states.map((state, index) => [state, numeric[index]]));
              family.states.sort((left, right) => values.get(left) - values.get(right));
            }
          }
          if (categoryPath === 'sys.material') {
            const materialTokens = tokens.filter((token) => token.path.startsWith(`${categoryPath}.`));
            const first = materialTokens[0];
            if (first) addAssembled('material', 'Surface finish', `${categoryPath}.surface-finish`, categoryNode, {
              tokens: materialTokens, source: first.source, sourceHref: first.href,
              sourcePath: first.path, lifecycle: familyLifecycle(categoryNode),
            });
          }
        } else {
          for (const [recordName, recordNode] of catalogEntries(categoryNode)) {
            const recordPath = `${categoryPath}.${recordName}`;
            const recordTokens = tokens.filter((token) => token.path === recordPath || token.path.startsWith(`${recordPath}.`));
            const extension = recordNode.$extensions?.['app.caelos'];
            const line = lineOf(pathLines, [rootName, categoryName, recordName]);
            const recordCard = {
              tokens: recordTokens, source: `${file}:L${line}`, sourceHref: `${sourceUrl}#L${line}`,
              sourcePath: recordPath, lifecycle: familyLifecycle(recordNode),
            };
            if (recordPath === 'primitives.shared.icon' && extension?.glossary) {
              const family = familyFor(`${recordPath}.glyphs`, 'Glyphs · Default + Comfortable', recordNode);
              const glyphTokens = ['ink', 'size', 'stroke-weight.default', 'stroke-weight.comfortable', 'artwork-coverage']
                .map((suffix) => tokenIndex.get(`${recordPath}.${suffix}`));
              for (const glyph of await glyphCards(recordPath, extension, tokenIndex, repository, revision)) {
                const tokens = glyph.name === 'MainChat' ? [...glyphTokens,
                  ...['base.border.px-1', 'base.ratio.fraction-0-45'].map((tokenPath) => tokenIndex.get(tokenPath))] : glyphTokens;
                addCard(family, glyph.name, { ...recordCard, tokens, glyph,
                  source: glyph.profiles[0].source, sourceHref: glyph.profiles[0].sourceHref });
              }
              const textFamily = familyFor(`${recordPath}.text-only`, 'Text-only actions', recordNode);
              for (const word of extension.glossary.textOnly) addCard(textFamily, word, {
                ...recordCard, tokens: [tokenIndex.get(`${recordPath}.ink`)], textOnly: word,
              });
              const statusFamily = familyFor(`${recordPath}.status-references`, 'Status references', recordNode);
              for (const reference of extension.glossary.statusReferences) addCard(statusFamily, reference.component, {
                ...recordCard, tokens: [], statusReference: reference,
              });
            }
            if (recordPath === 'primitives.shared.glass') {
              addAssembled('material', 'Surface finish', `${categoryPath}.surface-finish`, recordNode, recordCard);
            } else if (recordPath === 'primitives.shared.cloud') {
              addAssembled('cloud', 'Cloud states', `${categoryPath}.cloud-states`, recordNode, recordCard);
            } else if (recordPath === 'primitives.shared.recipes-focus') {
              addAssembled('focus', 'Interaction states', `${categoryPath}.interaction-states`, recordNode, recordCard);
            }
            // The component that is written from a recipe card comes first. The page of tier 1 shows values, and draws
            // each icon from the catalog.
            const live = (cards && tier > 1 ? liveCard(cards, recordPath) : undefined) ?? (generated.has(recordPath)
              ? { componentName: componentName(recordName), states: (extension?.states?.length ? extension.states : ['default']).map((state) => [state]) }
              : undefined);
            if (live) {
              const family = familyFor(recordPath, recordName, recordNode);
              family.componentName = live.componentName;
              for (const [state, props] of live.states) addCard(family, state, { ...recordCard, still: live.still, props });
            } else if (recordTokens.length > 0) {
              for (const token of recordTokens) {
                const familyPath = token.path === recordPath ? recordPath : token.path.split('.').slice(0, -1).join('.');
                const title = familyPath.slice(categoryPath.length + 1);
                const family = familyFor(familyPath, title, recordNode);
                family.skipReason = gaps.get(recordPath);
                addCard(family, token.path.split('.').at(-1), tokenCard(token, tokenIndex));
              }
            } else {
              const family = familyFor(`${categoryPath}.open-inventory`, 'Open inventory', categoryNode);
              family.incomplete = false;
              family.inventory = true;
              addCard(family, recordName, {
                ...recordCard,
                record: {
                  description: recordNode.$description,
                  status: extension?.status ?? 'not recorded',
                  slots: extension?.slots,
                  variants: extension?.variants,
                  states: extension?.states,
                  skipReason: gaps.get(recordPath),
                  incomplete: extension === undefined,
                },
              });
            }
          }
        }
        for (const family of families.values()) {
          if (!family.componentName) {
            const lifecycles = new Set(Object.values(family.cards).map((card) => card.lifecycle));
            family.lifecycle = lifecycles.size === 1 ? [...lifecycles][0] : 'mixed';
          }
        }
        categories.push({ name: categoryPath, families: [...families.values()] });
      }
    }
    const tierData = { file, id: `tier-${file.replace(/[^a-z0-9]+/giu, '-')}`, title: titleFromFile(file), categories };
    const laterTier = file === '01-primitives.tokens.json' ? 'tier-1' : file === '02-controls.tokens.json' ? 'tier-2' : undefined;
    tiers.push(laterTier && options.catalog === path.join(root, 'token_catalog')
      ? await figmaLaterTier(tierData, tokens, tokenIndex, usedBy, laterTierConfigs[laterTier], { file, document, pathLines, sourceUrl }) : tierData);
  }

  if (cards) tiers.push(cardsPage(cards, `${repository}/blob/${revision}`));
  const now = new Date(options.now).getTime();
  const dates = allDrafts.map((value) => Date.parse(value)).filter(Number.isFinite);
  const oldestDraftDays = dates.length === 0 ? null : Math.floor((now - Math.min(...dates)) / 86_400_000);
  return { build: { commit: revision, repository }, tiers, draftCount: allDrafts.length, oldestDraftDays, gaps: generation.gaps };
}

// The page gets the older components by name, and each written component by its platform and name.
function dataPlugin(catalog, generated, written) {
  const imports = written.map(({ platform, name }, index) =>
    `import { ${name} as C${index} } from ${JSON.stringify(path.join(generated, platform, 'index.ts'))};\n`);
  const named = written.map(({ platform, name }, index) => `${JSON.stringify(`${platform}/${name}`)}: C${index}`);
  return {
    name: 'viewer-data',
    setup(buildContext) {
      // The components can be built into any folder. The behavior file that one imports, named by its card, stays in this package.
      buildContext.onResolve({ filter: /^[./]+\/src\/behavior\/[a-z]+\.[a-z]+\.[A-Za-z-]+$/ }, ({ path: name }) => ({ path: path.join(root, 'src/behavior', `${path.basename(name)}.ts`) }));
      buildContext.onResolve({ filter: /^viewer:data$/ }, () => ({ path: 'viewer:data', namespace: 'viewer-data' }));
      buildContext.onLoad({ filter: /.*/, namespace: 'viewer-data' }, () => ({
        loader: 'ts',
        resolveDir: generated,
        contents: `import * as older from ${JSON.stringify(path.join(generated, 'index.ts'))};\n${imports.join('')}`
          + `export const components = { ...older, ${named.join(', ')} };\nexport const catalog = ${JSON.stringify(catalog)};`,
      }));
    },
  };
}

async function bundle(options, catalog, written) {
  await mkdir(options.out, { recursive: true });
  const fontsOut = path.join(options.out, 'fonts');
  await mkdir(fontsOut, { recursive: true });
  const fontWeights = new Map([[400, 'Regular'], [500, 'Medium'], [600, 'SemiBold']]);
  for (const [, name] of fontWeights) await copyFile(path.join(root, 'viewer/fonts', `CaelumSans-${name}.woff2`), path.join(fontsOut, `CaelumSans-${name}.woff2`));
  await copyFile(path.join(root, 'viewer/fonts/OFL.txt'), path.join(fontsOut, 'OFL.txt'));
  await writeFile(path.join(fontsOut, 'fonts.css'), [...fontWeights].map(([weight, name]) =>
    `@font-face { font-family: "Caelum Sans"; src: url("./CaelumSans-${name}.woff2") format("woff2"); font-style: normal; font-weight: ${weight}; font-display: swap; }`).join('\n'));
  await writeReferences(path.join(options.out, 'figma-reference'));
  const plugin = dataPlugin(catalog, options.generated, written);
  await build({
    absWorkingDir: root,
    bundle: true,
    entryNames: 'app',
    entryPoints: [path.join(root, 'viewer/src/main.tsx')],
    format: 'iife',
    jsx: 'automatic',
    nodePaths: dependencyPaths,
    outdir: options.out,
    plugins: [plugin],
    platform: 'browser',
    sourcemap: false,
  });
  const cssPath = path.join(options.out, 'app.css');
  await writeFile(cssPath, `${await readFile(cssPath, 'utf8')}\n${assembledCss()}\n${figmaSnapshotCss(catalog)}`);
  const server = await build({
    absWorkingDir: root,
    bundle: true,
    entryPoints: [path.join(root, 'viewer/src/render.tsx')],
    format: 'cjs',
    jsx: 'automatic',
    nodePaths: dependencyPaths,
    loader: { '.css': 'empty' },
    plugins: [plugin],
    platform: 'node',
    write: false,
  });
  const source = server.outputFiles.find((file) => file.path.endsWith('.js'))?.text ?? server.outputFiles[0]?.text;
  if (!source) throw new Error('Server renderer did not emit JavaScript');
  const serverModule = { exports: {} };
  const evaluate = new Function('module', 'exports', 'require', source);
  evaluate(serverModule, serverModule.exports, requireFromViewer);
  const app = serverModule.exports.render();
  const template = await readFile(path.join(root, 'viewer/index.html'), 'utf8');
  const html = template
    .replace('<!--VIEWER_HEAD-->', '<link rel="stylesheet" href="./app.css" /><script defer src="./app.js"></script>')
    .replace('<!--VIEWER_APP-->', app);
  await writeFile(path.join(options.out, 'index.html'), html);
}

try {
  const options = argumentsFor(process.argv.slice(2));
  if (options.candidate) {
    process.stdout.write("build:viewer: skipped in candidate mode (the PR's own catalog is built by the viewer test in the unit workflow)\n");
  } else if (options.firstCommit) {
    process.stdout.write("build:viewer: skipped for a repository's first commit (--base none: there is no commit for source links to point at)\n");
  } else {
    const files = (await readdir(options.catalog)).filter((file) => /^0[0-6]-.*\.tokens\.json$/u.test(file)).sort();
    if (files.length === 0) throw new Error(`catalog folder has no tier files: ${options.catalog}`);
    const generation = await generatorResult(options);
    const catalog = await catalogData(options, generation, files);
    await bundle(options, catalog, generation.cards.written);
    process.stdout.write(`Viewer built: ${path.join(options.out, 'index.html')} (${catalog.tiers.length} tiers, ${catalog.gaps.length} gaps)\n`);
  }
} catch (error) {
  process.stderr.write(`Viewer build failed: ${error.message}\n`);
  process.exitCode = 1;
}
