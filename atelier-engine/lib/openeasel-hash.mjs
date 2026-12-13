import { createHash } from 'node:crypto';

export function canonical(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

export function hash(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : canonical(value ?? null)).digest('hex');
}
