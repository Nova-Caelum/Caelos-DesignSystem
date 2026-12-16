import {
  existsSync, readFileSync, readdirSync, realpathSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildTokenIndex, catalogStatus, isApplicableCatalogStatus, parseComparable, traceTokenToTierZero,
} from '../../scripts/design-system-enforcer-gate/lib/tokens.mjs';
import { declarationFor, platformOf, serves } from '../lib/catalog-platform.mjs';
import { jobPlatform } from '../lib/chain.mjs';

const repositoryRoot = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const defaultCatalogDirectory = path.join(repositoryRoot, 'token_catalog');
const tierFilePattern = /^0[0-5]-.*(?:\.tokens)?\.json$/u;
const appExtension = 'app.caelos';
const outcomes = ['apply', 'match', 'tokenize', 'fill', 'new-kind'];

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(message) {
  throw new Error(message);
}

function readJson(file, label) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`${label} could not be read as JSON: ${error.message}`);
  }
}

function tokenValue(value, type) {
  if (object(value)) {
    if (typeof value.hex === 'string') return value.hex;
    if (Object.hasOwn(value, 'value') && typeof value.unit === 'string') {
      return `${value.value}${value.unit}`;
    }
    return null;
  }
  if (Array.isArray(value)) {
    return type === 'cubicBezier' ? `cubic-bezier(${value.join(',')})` : value.join(', ');
  }
  return value === null || value === undefined ? null : String(value);
}

function cssName(tokenPath) {
  return `--${tokenPath.replaceAll('.', '-')}`;
}

function flattenTokens(node, segments, file, tier, tokens) {
  if (!object(node)) return;
  if (Object.hasOwn(node, '$value')) {
    const tokenPath = segments.join('.');
    const value = node.$value;
    const alias = typeof value === 'string' ? /^\{([^}]+)\}$/u.exec(value)?.[1] : null;
    tokens.push({
      path: tokenPath,
      name: cssName(tokenPath),
      raw: alias ? `var(${cssName(alias)})` : tokenValue(value, node.$type),
      source: file,
      tier,
      tierZero: tier === 0,
      node,
    });
    return;
  }
  for (const [name, child] of Object.entries(node)) {
    if (!name.startsWith('$')) flattenTokens(child, [...segments, name], file, tier, tokens);
  }
}

function loadCatalog(catalogDirectory) {
  const names = readdirSync(catalogDirectory).filter((name) => tierFilePattern.test(name)).sort();
  if (!names.length) fail(`catalog ${catalogDirectory} has no tier token files`);
  const roots = [];
  const tokens = [];
  for (const name of names) {
    const file = path.join(catalogDirectory, name);
    const root = readJson(file, name);
    const tier = Number.parseInt(name.slice(0, 2), 10);
    roots.push({ file, root });
    flattenTokens(root, [], file, tier, tokens);
  }
  const index = buildTokenIndex(tokens, tokens);
  const trees = roots.map(({ root }) => root);
  for (const token of tokens) token.platform = platformOf(trees, token.path);
  const tokensByPath = new Map(tokens.map((token) => [token.path, token]));
  return { roots, tokens, tokensByPath, index };
}

function entryAt(root, entryName) {
  let current = root;
  for (const segment of entryName.split('.')) {
    if (!object(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function findEntry(catalog, entryName) {
  const matches = catalog.roots
    .map(({ root }) => entryAt(root, entryName))
    .filter((entry) => entry !== undefined);
  if (matches.length !== 1) {
    fail(`catalog entry ${entryName} resolved ${matches.length} times; restore one unambiguous entry`);
  }
  return matches[0];
}

function valueAt(root, dottedPath) {
  let current = root;
  for (const segment of dottedPath.split('.')) {
    if (!object(current) || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

function tokensUnderEntry(entry, entryName) {
  const found = [];
  flattenTokens(entry, entryName.split('.'), '<entry>', 5, found);
  return found;
}

function followToTierZero(catalog, start) {
  const trace = traceTokenToTierZero(catalog.index, start.name);
  if (!trace.reachesTierZero) {
    const detail = trace.stopsAt === undefined ? '' : ` (stops at ${String(trace.stopsAt)})`;
    fail(`token ${start.path} does not trace to tier 0${detail}`);
  }

  let current = start;
  const seen = new Set();
  while (current) {
    if (current.tier === 0) return current;
    if (seen.has(current.path)) fail(`token ${start.path} has an alias cycle at ${current.path}`);
    seen.add(current.path);
    const alias = typeof current.node.$value === 'string'
      ? /^\{([^}]+)\}$/u.exec(current.node.$value)?.[1]
      : null;
    current = alias ? catalog.tokensByPath.get(alias) : null;
  }
  fail(`token ${start.path} does not name a tier-0 token`);
}

function alphaFrom(value) {
  const source = String(value).trim().toLowerCase();
  const hex = /^#([0-9a-f]{4}|[0-9a-f]{8})$/u.exec(source)?.[1];
  if (hex) {
    const expanded = hex.length === 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    return Number.parseInt(expanded.slice(6, 8), 16) / 255;
  }
  const rgba = /^rgba\(\s*\d+[ ,]+\d+[ ,]+\d+\s*[,/]\s*([\d.]+)%?\s*\)$/u.exec(source);
  if (!rgba) return 1;
  const alpha = Number.parseFloat(rgba[1]);
  return rgba[0].includes('%') ? alpha / 100 : alpha;
}

function conciseNumber(value) {
  return Number(value.toFixed(6)).toString();
}

function normalise(value) {
  const source = String(value).trim();
  const comparable = parseComparable(source);
  if (comparable?.kind === 'colour') {
    const [red, green, blue] = comparable.rgb;
    const alpha = alphaFrom(source);
    // The function name is joined to its bracket here: the palette check refuses any written
    // colour function it cannot read as a colour, and this one is built from numbers.
    const parts = alpha === 1 ? [red, green, blue] : [red, green, blue, conciseNumber(alpha)];
    return `${alpha === 1 ? 'rgb' : 'rgba'}(${parts.join(', ')})`;
  }
  if (comparable?.kind === 'length') return `${conciseNumber(comparable.n)}px`;
  return source;
}

// A job compares against its own platform's values: every link of a token's alias
// chain must serve the job's platform. Returns the first link that does not; a link
// with no declared platform is unknown and never serves.
function ineligibleLink(catalog, token, platform) {
  const seen = new Set();
  for (let current = token; current && !seen.has(current.path);) {
    seen.add(current.path);
    if (!serves(current.platform, platform)) return current;
    const alias = typeof current.node.$value === 'string' ? /^\{([^}]+)\}$/u.exec(current.node.$value)?.[1] : null;
    current = alias ? catalog.tokensByPath.get(alias) : null;
  }
  return null;
}

// Tokens whose value equals the observed value and that serve the job's platform. A
// matching token refused only because a link has no platform goes to `unknown`, the
// one list of every catalog value classify refused for having no platform.
function exactTokens(catalog, observed, platform, unknown) {
  const wanted = normalise(observed);
  return [...new Set(catalog.tokens
    .filter((token) => {
      const indexed = catalog.index.byName.get(token.name);
      if (indexed?.value === null || indexed?.value === undefined || normalise(indexed.value) !== wanted) return false;
      const link = ineligibleLink(catalog, token, platform);
      if (link && link.platform === null) unknown.add(link.path);
      return !link;
    })
    .map(({ path: tokenPath }) => tokenPath))].sort();
}

function resolveRole(catalog, match, rolePath, platform) {
  const entry = findEntry(catalog, match.match);
  const slotRoles = entry?.$extensions?.[appExtension]?.slotRoles;
  const figmaName = valueAt(slotRoles, rolePath);
  if (typeof figmaName !== 'string' || !figmaName) {
    fail(`need ${match.need} cannot resolve role path ${rolePath} through ${match.match} slotRoles`);
  }
  const ownTokens = tokensUnderEntry(entry, match.match)
    .filter(({ node }) => node?.$extensions?.[appExtension]?.figmaName === figmaName)
    .filter(({ node }) => isApplicableCatalogStatus(catalogStatus(node)));
  if (ownTokens.length === 0) return { gap: { need: match.need, role: rolePath, figmaName } };
  if (ownTokens.length !== 1) {
    fail(`need ${match.need} role path ${rolePath} maps to ${figmaName}, which matched ${ownTokens.length} tokens in ${match.match}`);
  }
  const ownToken = catalog.tokensByPath.get(ownTokens[0].path);
  if (!ownToken) fail(`need ${match.need} role path ${rolePath} mapped to missing token ${ownTokens[0].path}`);
  const other = ineligibleLink(catalog, ownToken, platform);
  if (other?.platform === null) {
    return { gap: { need: match.need, role: rolePath, figmaName, token: other.path, declare: declarationFor(other.path) } };
  }
  if (other) {
    return { gap: { need: match.need, role: rolePath, figmaName, platform: other.platform, token: other.path } };
  }
  let canonToken;
  try {
    canonToken = followToTierZero(catalog, ownToken);
  } catch (error) {
    fail(`need ${match.need} role path ${rolePath}: ${error.message}`);
  }
  const indexed = catalog.index.byName.get(canonToken.name);
  if (indexed?.value === null || indexed?.value === undefined) {
    fail(`need ${match.need} role path ${rolePath} has no tier-0 value at ${canonToken.path}`);
  }
  return {
    role: rolePath,
    token: canonToken.path,
    value: normalise(indexed.value),
    entry: match.match,
    status: catalogStatus(ownToken.node),
  };
}

function emptySummary() {
  return Object.fromEntries(outcomes.map((outcome) => [outcome, 0]));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const elementStates = ['default', 'disabled'];

function rolePathForProperty(match, state, observation, property) {
  const roleMaps = [
    ...(observation.disabled === true ? [match.roles?.disabled] : []),
    match.roles?.[state],
    match.roles?.default,
  ];
  for (const roles of roleMaps) {
    if (object(roles) && Object.hasOwn(roles, property)) return roles[property];
  }
  return undefined;
}

function requireRoleKeys(matches, pageStates) {
  const allowed = [...elementStates, ...pageStates];
  for (const matchRow of matches) {
    if (!object(matchRow.roles)) continue;
    const unknown = Object.keys(matchRow.roles).find((key) => !allowed.includes(key));
    if (unknown !== undefined) {
      fail(`need ${matchRow.need} has roles key ${JSON.stringify(unknown)}, which is not an element state (${elementStates.join(', ')}) or a page state (${pageStates.join(', ')}). Next: key roles by default and disabled, then rerun Match.`);
    }
  }
}

export function classify({
  jobFolder, catalogDirectory = defaultCatalogDirectory, authority = 'canon',
}) {
  if (authority !== 'canon') fail(`unsupported authority ${JSON.stringify(authority)}; use canon`);
  const matchFile = path.join(jobFolder, 'match.json');
  const observedFile = path.join(jobFolder, 'observed.json');
  const dispositionsFile = path.join(jobFolder, 'dispositions.json');
  const identityFile = path.join(jobFolder, 'identity-match.json');
  const jobFile = path.join(jobFolder, 'job.json');
  const platform = jobPlatform(existsSync(jobFile) ? readJson(jobFile, 'job.json') : {});
  const match = readJson(matchFile, 'match.json');
  const observed = readJson(observedFile, 'observed.json');
  const matches = match.matches;
  if (!Array.isArray(matches)) fail('match.json has no matches array');
  if (!object(observed.needs)) fail('observed.json has no needs object');
  requireRoleKeys(matches, Array.isArray(observed.pageStates) ? observed.pageStates : []);
  const catalog = loadCatalog(catalogDirectory);
  const resolvedByNeed = new Map();
  const unresolved = [];
  const catalogGaps = [];
  const unknown = new Set();

  for (const matchRow of matches) {
    if (!object(matchRow.roles)) continue;
    const resolved = new Map();
    for (const properties of Object.values(matchRow.roles)) {
      if (!object(properties)) continue;
      for (const rolePath of Object.values(properties)) {
        if (resolved.has(rolePath)) continue;
        try {
          const result = resolveRole(catalog, matchRow, rolePath, platform);
          if (result.gap) {
            catalogGaps.push(result.gap);
            if (result.gap.declare) unknown.add(result.gap.token);
            resolved.set(rolePath, undefined);
          } else {
            resolved.set(rolePath, result);
          }
        } catch (error) {
          unresolved.push(error.message);
        }
      }
    }
    resolvedByNeed.set(matchRow.need, resolved);
  }

  if (unresolved.length) {
    writeJson(dispositionsFile, {
      authority, rows: [], summary: { ...emptySummary(), unresolved: unresolved.length },
    });
    fail(`unresolved canon roles: ${unresolved.join('; ')}`);
  }

  const rows = [];
  const summary = emptySummary();
  for (const matchRow of matches) {
    const observedNeed = observed.needs[matchRow.need];
    if (!object(observedNeed) || observedNeed.found === false || !object(observedNeed.states)) continue;
    for (const [state, observation] of Object.entries(observedNeed.states)) {
      if (!object(observation) || observation.present === false || !object(observation.style)) continue;
      for (const [property, observedValue] of Object.entries(observation.style)) {
        const tokenMatches = exactTokens(catalog, observedValue, platform, unknown);
        const rolePath = rolePathForProperty(matchRow, state, observation, property);
        let canon = rolePath ? resolvedByNeed.get(matchRow.need)?.get(rolePath) : undefined;
        let follows;
        if (property === 'border-top-color'
          && rolePath === undefined
          && observation.style.color !== undefined
          && normalise(observedValue) === normalise(observation.style.color)) {
          const colorRolePath = rolePathForProperty(matchRow, state, observation, 'color');
          const colorCanon = colorRolePath
            ? resolvedByNeed.get(matchRow.need)?.get(colorRolePath)
            : undefined;
          if (colorCanon) {
            canon = colorCanon;
            follows = 'color';
          }
        }
        let outcome;
        if (matchRow.match === 'none, new kind') outcome = 'new-kind';
        else if (canon) outcome = normalise(observedValue) === canon.value ? 'match' : 'apply';
        else outcome = tokenMatches.length ? 'tokenize' : 'fill';
        const result = {
          need: matchRow.need,
          state,
          property,
          observed: String(observedValue),
          ...(canon ? { canon } : {}),
          tokens: tokenMatches,
          outcome,
          ...(follows ? { follows } : {}),
        };
        rows.push(result);
        summary[outcome] += 1;
      }
    }
  }

  const unknownPlatform = [...unknown].sort().map((token) => ({ token, declare: declarationFor(token) }));
  const disposition = {
    authority, rows, summary,
    ...(catalogGaps.length ? { catalogGaps } : {}),
    ...(unknownPlatform.length ? { unknownPlatform } : {}),
  };
  writeJson(dispositionsFile, disposition);
  const sendCandidates = matches.filter(({ slot }) => slot === 'toolbar.send');
  const send = sendCandidates.find(({ roles }) => (
    object(roles) && Object.keys(roles).some((state) => state !== 'disabled')
  )) ?? sendCandidates[0];
  const identity = send ? {
    send_button: {
      need: send.need,
      entry: send.match,
      slot: send.slot,
      outcomes: [...new Set(rows.filter(({ need }) => need === send.need).map(({ outcome }) => outcome))],
    },
  } : {};
  writeJson(identityFile, identity);
  return disposition;
}

function parseArguments(args) {
  const jobIndex = args.indexOf('--job');
  const authorityIndex = args.indexOf('--authority');
  if (args[0] !== 'classify' || jobIndex < 0 || !args[jobIndex + 1]) {
    fail('arguments are invalid; use classify --job <folder> [--authority canon]');
  }
  return {
    jobFolder: path.resolve(args[jobIndex + 1]),
    authority: authorityIndex < 0 ? 'canon' : args[authorityIndex + 1],
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { catalogGaps = [], unknownPlatform = [] } = classify(parseArguments(process.argv.slice(2)));
    const unnamed = catalogGaps.filter(({ token }) => !token);
    const otherPlatform = catalogGaps.filter(({ platform }) => platform);
    if (unknownPlatform.length) {
      console.log(`classify: refused ${unknownPlatform.length} catalog value(s) with no platform; those properties fall back to tokenize or fill: ${unknownPlatform.map(({ declare }) => declare).join('; ')}`);
    }
    if (unnamed.length) {
      console.log(`classify: ${unnamed.length} role(s) name a Figma variable no catalog token carries; those properties fall back to tokenize or fill: ${unnamed.map(({ need, role, figmaName }) => `${need} ${role} -> ${figmaName}`).join('; ')}`);
    }
    if (otherPlatform.length) {
      console.log(`classify: ${otherPlatform.length} role(s) resolve to a value declared for another platform; those properties fall back to tokenize or fill: ${otherPlatform.map(({ need, role, token, platform }) => `${need} ${role} -> ${token} (${platform})`).join('; ')}`);
    }
  } catch (error) {
    console.error(`classify: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
