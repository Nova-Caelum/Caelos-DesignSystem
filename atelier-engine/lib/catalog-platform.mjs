// The platform a catalog value serves: one rule, read by classify, gap repair and
// its recount, lint and OpenEasel generation.
//
// Mobile and desktop are two interfaces (Daniel, 2026-12-08). Every value resolves
// to exactly one of mobile, desktop or shared, so no step ever meets an unknown one:
//   1. a platform declared on the value itself wins;
//   2. else the nearest declaring ancestor (an entry) gives its platform to its values;
//   3. else, in a family that holds a declared mobile profile (the type size and line
//      scales: mobile label 16 and body 20 sit beside desktop label 14 and body 16),
//      an unstated role is the desktop scale;
//   4. else the value is shared, and shared serves every platform.
export const PLATFORMS = Object.freeze(['mobile', 'desktop', 'shared']);

export const PROFILE_SCALES = Object.freeze([
  'primitives.shared.typography.size',
  'primitives.shared.typography.line',
]);

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// A node's own declaration, if it states one. A value may also carry a bare
// `platform` beside `$value`; a group never does, since its keys are children.
function declared(node) {
  const info = node.$extensions?.['app.caelos'];
  if (record(info) && Object.hasOwn(info, 'platform')) return { platform: info.platform };
  if (Object.hasOwn(node, '$value') && Object.hasOwn(node, 'platform')) return { platform: node.platform };
  return null;
}

// `roots` is one catalog tree or a list of them (tier files); the first tree that
// holds the value decides. `path` is a dotted path or its segments. Returns
// undefined only when no tree holds a value at that path.
export function platformOf(roots, path) {
  const segments = Array.isArray(path) ? path : String(path).split('.');
  for (const root of Array.isArray(roots) ? roots : [roots]) {
    let node = root;
    let nearest = null;
    for (const segment of segments) {
      node = record(node) && Object.hasOwn(node, segment) ? node[segment] : undefined;
      if (!record(node)) break;
      nearest = declared(node) ?? nearest;
    }
    if (!record(node) || !Object.hasOwn(node, '$value')) continue;
    if (nearest) return nearest.platform;
    const dotted = segments.join('.');
    return PROFILE_SCALES.some((scale) => dotted.startsWith(`${scale}.`)) ? 'desktop' : 'shared';
  }
  return undefined;
}

// Whether a value resolved to `platform` may be used by a job on `job`.
export function serves(platform, job) {
  return platform === 'shared' || platform === job;
}
