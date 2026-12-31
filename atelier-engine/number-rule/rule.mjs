// Daniel's number rule (2026-12-27): what happens to a number that is typed on a recipe card. One number in, one decision out.
// It reads and writes no file. The limits and the groups come from jobs.yaml, and README.md has the rule in words.
// All that it needs of the card is in a line of the log (typed, field, platform), so a check can run it again from there.
import { PLATFORMS, platformOf, serves } from '../lib/catalog-platform.mjs';
import { isObject } from '../lib/recipe-data.mjs';

const EXTENSION = 'app.caelos';
const NUMBER = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|[a-z]*)$/i;

// The groups that a place takes. A place is a CSS field, or <field>.<slot> for a slot of a shape.
export function groupsOf(place, { scopes, shapes }) {
  const [field, slot] = place.split('.');
  if (slot === undefined) return scopes.scopes.find(({ properties }) => properties.includes(field))?.takes ?? [];
  return [...new Set(Object.values(shapes.shapes).filter(({ fields }) => fields.includes(field)).flatMap(({ slots }) => slots[slot] ?? []))];
}

// Each number of the foundation, in the order of the file. `signed` says that Daniel stands behind it: it is approved, and
// it is not a token that the rule added and that he did not speak about since then.
export function numberTokens(foundations, log) {
  const last = new Map(log.map((line) => [line.token, line]));
  const added = new Set();
  for (const { token, decision } of log) {
    if (decision === 'add') added.add(token);
    if (decision === 'approve') added.delete(token);
  }
  const tokens = [];
  const walk = (node, path) => {
    if (!isObject(node)) return;
    if (!Object.hasOwn(node, '$value')) {
      for (const [key, child] of Object.entries(node)) if (!key.startsWith('$')) walk(child, [...path, key]);
      return;
    }
    const { value: number, unit = 'none' } = isObject(node.$value) ? node.$value : { value: node.$value };
    if (typeof number !== 'number') return;
    const name = path.join('.');
    const { status, lifecycle } = node.$extensions?.[EXTENSION] ?? {};
    const approved = status === 'canon' && lifecycle !== 'draft';
    // An opened token serves its old platform only, until his yes is in the log.
    const platform = last.get(name)?.decision === 'open' ? last.get(name).from : platformOf(foundations, path);
    tokens.push({ name, number, unit, approved, signed: approved && !added.has(name), platform: PLATFORMS.includes(platform) ? platform : null });
  };
  walk(foundations, []);
  return tokens;
}

// In percent of the number on the card. From a 0 it is 0 or Infinity, so only a 0 is near a 0.
const distanceOf = (number, token) => (number === token ? 0 : Number(((Math.abs(number - token) / number) * 100).toFixed(9)));

// The decision about one number: `typed` is its text, `place` is where it is (groupsOf), and `platform` is that of the card.
// `exact` says that Daniel wants this number and no near one. The second argument is what the rule looks at.
// `number` and `unit` are the value of the token that the card gets. `takes` names the units of the place, for a number that stops at its unit.
export function decide({ typed, place, platform, exact = false }, { jobs, scopes, shapes, foundations, log }) {
  const answer = (what, near, more) => ({
    decision: what, reason: null, token: near?.name ?? null, number: near?.number, unit: near?.unit, nearest: near?.name ?? null, distance: near?.distance ?? null, from: null, ...more });
  const stop = (reason, near, more) => answer('stop', near, { reason, ...more });

  const [, digits, typedUnit] = NUMBER.exec(typed.trim()) ?? [];
  const unit = typedUnit?.toLowerCase() || 'none';
  const inSlot = place.includes('.');
  const all = groupsOf(place, { scopes, shapes }).flatMap((group) => jobs.groups.filter((job) => job.group === group));
  if (digits === undefined || (unit === '%' && !inSlot && all.some((job) => job['slot-only']))) return stop('needs-shape');
  if (/^(?:box|text)-shadow\b/.test(place)) return stop('shadow');
  if (Number(digits) < 0) return stop('negative');
  if (!all.length && unit === 'none') return stop('no-job');
  // A 0 with no unit is zero in every unit.
  const zero = Number(digits) === 0 && unit === 'none';
  const usable = all.filter((job) => inSlot || !job['slot-only']);
  const takers = zero ? all : usable.filter(({ takes }) => Object.hasOwn(takes, unit));
  if (!takers.length) return stop('unit', null, { takes: [...new Set(usable.flatMap(({ takes }) => Object.keys(takes)))] });
  // Cut to 15 digits, because 57 * 0.01 is 0.5700000000000001.
  const amount = ({ takes }) => (zero ? 0 : Number((Number(digits) * takes[unit]).toPrecision(15)));

  const tokens = numberTokens(foundations, log);
  const servesCard = (token) => serves(token.platform, platform);
  // In the order of the groups of the place, and then in the order of the file. A sort keeps that order where nothing else decides.
  const counted = takers.flatMap((job) => tokens
    .filter((token) => token.unit === job.unit && token.name.startsWith(`${job.group}.`))
    .map((token) => ({ ...token, tie: job.tie, distance: distanceOf(amount(job), token.number) })))
    .filter(({ distance }) => distance !== Infinity);
  const nearest = (list) => [...list].sort((a, b) => a.distance - b.distance
    || (a.tie === 'larger' ? b.number - a.number : a.number - b.number)
    || servesCard(b) - servesCard(a))[0];
  // The token within `limit` that the card gets. A card for one platform looks at its own tokens first. After them it looks at
  // the ones of the other platform with exactly this number, and at the ones that do not say their platform.
  const choose = (list, limit) => {
    const near = list.filter(({ distance }) => distance <= limit);
    if (platform === 'shared') return nearest(near);
    return nearest(near.filter(servesCard)) ?? nearest(near.filter((token) => token.platform === null || token.distance === 0));
  };

  const limit = exact ? 0 : jobs.link;
  const approved = choose(counted.filter((token) => token.approved), limit);
  const found = approved ?? choose(counted.filter((token) => !token.approved), limit);
  if (found) {
    if (!found.platform) return stop('blank-platform', found);
    if (!approved && !exact) return answer('wait', found);
    return servesCard(found) ? answer('link', found) : answer('open', found, { from: found.platform });
  }

  const job = takers.find(({ add }) => add);
  if (!job) return stop('named-group');
  const near = nearest(counted.filter((token) => token.signed && token.platform && (platform === 'shared' || servesCard(token))));
  const number = amount(job);
  const name = `${job.group}.${job.name}-${String(number).replace('.', '-')}`;
  if (name.split('.').reduce((node, key) => node?.[key], foundations)) {
    throw new Error(`${name} is there already and is not ${number}${job.unit === 'none' ? '' : job.unit}. Correct that token in the foundation first`);
  }
  return answer(exact || near?.distance <= jobs.add ? 'add' : 'draft', near, { token: name, number, unit: job.unit });
}
