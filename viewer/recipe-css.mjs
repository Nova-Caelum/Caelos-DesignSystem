// Recipe nesting is flattened without changing declarations or theme selectors.
export function recipeCss(selector, recipe) {
  const declarations = [];
  const nested = [];
  for (const [key, value] of Object.entries(recipe)) {
    if (key.startsWith('@media ') || key.startsWith('@supports ')) {
      nested.push(`${key} {\n${recipeCss(selector, value)}\n}`);
    } else if (key.startsWith('&')) {
      const parent = selector.includes(',') ? `:is(${selector})` : selector;
      nested.push(recipeCss(key.replaceAll('&', parent), value));
    } else {
      if (value !== null && typeof value === 'object') throw new Error(`Unsupported recipe construct: ${key}`);
      const property = key.startsWith('--') ? key : key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
      declarations.push(`${property}: ${value};`);
    }
  }
  return [declarations.length ? `${selector} {\n${declarations.join('\n')}\n}` : '', ...nested].filter(Boolean).join('\n');
}
