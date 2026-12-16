// The platform a catalog value serves: one rule, read by classify, gap repair and
// its recount, lint and OpenEasel generation.
//
// Mobile and desktop are two interfaces, each with its own values (AGENTS.md; Daniel,
// pull request 156): a value whose platform is not stated is unknown, not shared.
//   1. a platform declared on the value itself wins;
//   2. else the nearest entry above it that declares one gives it its platform;
//   3. else the value is unknown (null). Nothing is guessed: a step that needs the
//      platform refuses the value and names the declaration to add.
// A path segment such as `shared` or `chat` names a product area, never a platform.
export const PLATFORMS = Object.freeze(['mobile', 'desktop', 'shared']);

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
// holds the value decides. `path` is a dotted path or its segments. Returns the
// declared platform, null for a value nothing declares, and undefined only when no
// tree holds a value at that path.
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
    if (record(node) && Object.hasOwn(node, '$value')) return nearest ? nearest.platform : null;
  }
  return undefined;
}

// Whether a value resolved to `platform` may be used by a job on `job`. Unknown,
// or anything that is not a platform, serves no job.
export function serves(platform, job) {
  return PLATFORMS.includes(platform) && (platform === 'shared' || platform === job);
}

// The refusal for a value with no platform: the reason and the declaration to add.
export function declarationFor(path) {
  const dotted = Array.isArray(path) ? path.join('.') : String(path);
  return `${dotted} has no platform: declare "platform" (mobile, desktop or shared) in its $extensions["app.caelos"] or on an entry above it`;
}
