import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tokenName } from '../style-dictionary.config.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const buildConfig = readFileSync(path.join(root, 'style-dictionary.config.mjs'), 'utf8');
const sourceNames = [...buildConfig.match(/const\s+files\s*=\s*\[([\s\S]*?)\]\s*;/)?.[1].matchAll(/["']([^"']+)["']/g) ?? []]
  .map((match) => match[1]);
const sources = sourceNames.map((name) => ({
  file: path.join(root, 'token_catalog', `${name}.tokens.json`),
  tier: Number.parseInt(name.slice(0, 2), 10),
}));

function collectEntries(node, tier, tokenPath = [], entries = []) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return entries;
  if (Object.hasOwn(node, '$value')) {
    entries.push({
      name: `--${tokenName(tokenPath)}`,
      tier,
      literal: !(typeof node.$value === 'string' && /^\{[^}]+\}$/.test(node.$value)),
    });
    return entries;
  }
  for (const [key, value] of Object.entries(node)) {
    if (!key.startsWith('$')) collectEntries(value, tier, [...tokenPath, key], entries);
  }
  return entries;
}

test('generated tokens.css literals exactly match literal-valued tier 0 catalog entries', () => {
  const catalog = new Map(sources.flatMap(({ file, tier }) =>
    collectEntries(JSON.parse(readFileSync(file, 'utf8')), tier).map((entry) => [entry.name, entry])));
  const css = readFileSync(path.join(root, 'generated', 'tokens.css'), 'utf8');
  const declarations = new Map([...css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)]
    .map((match) => [match[1], match[2].trim()]));
  const literalProperties = [...declarations].filter(([, value]) => !/\bvar\(/.test(value)).map(([name]) => name).sort();
  const literalTierZeroEntries = [...catalog]
    .filter(([, entry]) => entry.tier === 0 && entry.literal)
    .map(([name]) => name)
    .sort();

  for (const name of literalProperties) {
    assert.equal(catalog.get(name)?.tier, 0, `${name} is literal in generated CSS but is not mapped to tier 0`);
  }
  assert.deepEqual(literalProperties, literalTierZeroEntries);
});
