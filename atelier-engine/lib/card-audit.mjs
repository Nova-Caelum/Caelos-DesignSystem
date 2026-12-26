// What a card may use: its catalog values, its drawings and its behavior. The card writer is pure and asks here.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { deadEnds, objections, tokenName, trace } from './openeasel-lint.mjs';

const EXTENSION = 'app.caelos';

// `root` is the design system checkout, and `catalog` is its merged token catalog.
export function cardAudit({ root, catalog, tests = path.join(root, 'tests/behavior') }) {
  const read = new Map();
  const once = (key, make) => { if (!read.has(key)) read.set(key, make()); return read.get(key); };

  // Every reason why a value may not be used on a platform, down to tier 0.
  const value = (link, platform) => once(`${platform} ${link}`, () => {
    const traced = trace(catalog, `{${link}}`);
    const say = ({ rule, remedy }, at) => `value {${link}}: ${rule} on ${platform}, at ${at}. ${remedy}`;
    return [
      ...deadEnds(traced).map((found) => say(found, found.subject)),
      ...traced.chain.flatMap((token) => objections(token, platform).map((found) => say(found, token.reference))),
    ];
  });

  // A sentence is tested when the behavior check of the card has a test with the name of its key.
  const sentence = (id, key) => {
    const names = once(`tests ${id}`, () => {
      const file = path.join(tests, `${id}.check.mjs`);
      const code = existsSync(file) ? readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') : '';
      return new Set([...code.matchAll(/^\s*test\(\s*(['"`])(.+?)\1/gm)].map((match) => match[2]));
    });
    return names.has(key) ? [] : [`behavior of ${id}: no test for "${key}"`];
  };

  const behavior = (id) => existsSync(path.join(root, 'src/behavior', `${id}.ts`));

  // The variables that a drawing may name, as catalog links.
  const links = () => once('links', () => {
    const names = new Map();
    const walk = (node, keys) => {
      if (Object.hasOwn(node, '$value')) names.set(tokenName(keys), keys.join('.'));
      for (const [key, child] of Object.entries(node)) {
        if (!key.startsWith('$') && child && typeof child === 'object') walk(child, [...keys, key]);
      }
    };
    walk(catalog, []);
    return names;
  });

  function drawing(file) {
    const text = readFileSync(path.join(root, file), 'utf8');
    const [open] = /<svg\b[^>]*>/.exec(text);
    const own = (name) => new RegExp(`\\s${name}="([^"]*)"`).exec(open)?.[1];
    const inside = text.slice(text.indexOf(open) + open.length, text.lastIndexOf('</svg>')).replace(/>\s+</g, '><').trim();
    // The card sets the fill and the line of the whole icon. A shape that states neither gets what the drawing states.
    const bare = (name) => new RegExp(`<(?:path|circle|ellipse|line|polygon|polyline|rect)\\b(?![^>]*\\s${name}=)`).test(inside);
    const fill = own('fill');
    const kept = [
      bare('fill') && fill && fill !== 'none' ? ` fill="${fill}"` : '',
      bare('stroke') && own('stroke') === undefined ? ' stroke="none"' : '',
    ].join('');
    return { box: own('viewBox'), lines: kept ? `<g${kept}>${inside}</g>` : inside };
  }

  // A named list in the catalog, such as the icon list: each name with its drawings and the values they use,
  // or with the file that is not there.
  const drawings = (list) => once(`list ${list}`, () => {
    const keys = list.split('.');
    const node = keys.slice(0, -1).reduce((at, key) => at?.[key], catalog);
    const names = new Map();
    // The drawing of a profile, or the one drawing that the entry names for every profile.
    const own = (file, source) => (source && !existsSync(path.join(root, file)) ? source : file);
    const add = (entry) => {
      if (!entry || typeof entry !== 'object') return;
      if (Object.hasOwn(entry, 'glyph')) {
        const first = names.get(entry.glyph);
        names.set(entry.glyph, { ...entry.profileSources, ...first, source: first?.source ?? entry.source });
      }
      Object.values(entry).forEach(add);
    };
    add(node?.$extensions?.[EXTENSION]?.[keys.at(-1)]);
    return new Map([...names].map(([name, sources]) => {
      const files = Object.fromEntries(['default', 'comfortable'].map((profile) => [
        profile, sources[profile] ?? own(`assets/icons/${profile}/${name}.svg`, sources.source)]));
      const missing = Object.values(files).find((file) => !existsSync(path.join(root, file)));
      if (missing) return [name, { missing }];
      const profiles = Object.fromEntries(Object.entries(files).map(([profile, file]) => [profile, drawing(file)]));
      const used = Object.values(profiles).flatMap(({ lines }) => [...lines.matchAll(/var\((--[\w-]+)\)/g)].map((match) => match[1]));
      return [name, { profiles, links: [...new Set(used)].map((variable) => links().get(variable) ?? variable) }];
    }));
  });

  return { value, sentence, behavior, drawings };
}
