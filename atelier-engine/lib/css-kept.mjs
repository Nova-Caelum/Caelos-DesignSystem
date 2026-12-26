// The declarations of a written style sheet that a browser does not keep. The reader of the cards knows the names of the
// CSS properties. Only a browser knows their values, and it drops a wrong one without a word.
import { isMap, kebab } from './card-parts.mjs';
import { tokenName } from './openeasel-lint.mjs';

// The sheet comes from the card writer: one declaration on a line, and one bracket at the end of a line.
function* declarations(css) {
  const open = [];
  let head = '';
  for (const line of css.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((text) => text.trim()).filter(Boolean)) {
    if (line.endsWith('{')) { open.push(`${head} ${line.slice(0, -1)}`.trim()); head = ''; }
    else if (line === '}') open.pop();
    else if (line.endsWith(';') && open.length) {
      const colon = line.indexOf(':');
      yield { selector: open.at(-1), property: line.slice(0, colon), value: line.slice(colon + 1, -1).trim() };
    } else head = `${head} ${line}`.trim();
  }
}

// The part that a selector is about, by the name that the card gives it. Conditions sit inside :where().
function partOf(selector, card) {
  let plain = selector.split(',\n')[0];
  for (let last; last !== plain;) { last = plain; plain = plain.replace(/:where\([^()]*\)|\([^()]*\)/g, ''); }
  const wanted = /__([\w-]+)/.exec(plain)?.[1];
  const part = Object.keys(card.fixed.anatomy).find((name) => kebab(name) === wanted) ?? wanted ?? 'root';
  return plain.includes('::before') ? `${part} ::before` : part;
}

// The links of a card by the name of their variable, so that a message says what the card says.
function linksOf(card) {
  const names = new Map();
  const walk = (value) => {
    if (typeof value === 'string') for (const [link, name] of value.matchAll(/\{([\w.-]+)\}/g)) names.set(tokenName(name.split('.')), link);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isMap(value)) Object.values(value).forEach(walk);
  };
  walk(card.fixed);
  return names;
}

// `sheets` are { card, css }, and `tokens` is the text of generated/tokens.css: a variable counts with the value it has.
// Both can come from a pull request, so the page gets them as style sheets and values, never as HTML that can run.
export async function droppedValues(browser, sheets, tokens) {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html>');
    const all = sheets.flatMap(({ card, css }) => [...declarations(css)].map((line) => ({ ...line, card })));
    const kept = await page.evaluate(([values, lines]) => {
      const catalog = new CSSStyleSheet();
      catalog.replaceSync(values);
      document.adoptedStyleSheets = [catalog];
      const root = getComputedStyle(document.documentElement);
      // var(--name, fallback), from the inside out. A variable that only the app gives, with no fallback, stays.
      const known = (text) => {
        for (let from = text.lastIndexOf('var('); from >= 0; from = text.lastIndexOf('var(', from - 1)) {
          let end = from + 4;
          for (let depth = 1; depth; end += 1) depth += { '(': 1, ')': -1 }[text[end]] ?? 0;
          const [, name, fallback] = /^\s*(--[\w-]+)\s*(?:,([\s\S]*))?$/.exec(text.slice(from + 4, end - 1));
          const value = root.getPropertyValue(name).trim() || fallback?.trim();
          if (value) text = text.slice(0, from) + value + text.slice(end);
          if (from === 0) break;
        }
        return text;
      };
      const sheet = new CSSStyleSheet();
      return lines.map(({ selector, property, value }) => {
        try {
          const rule = sheet.cssRules[sheet.insertRule(`${selector} {}`)];
          rule.style.setProperty(property, known(value));
          return property.startsWith('--') || rule.style.length > 0;
        } catch { return false; }
      });
    }, [tokens, all.map(({ selector, property, value }) => ({ selector, property, value }))]);
    const found = new Map();
    for (const [index, { card, selector, property, value }] of all.entries()) {
      if (kept[index]) continue;
      const links = linksOf(card);
      const said = value.replace(/var\((--[\w-]+)\)/g, (whole, name) => links.get(name) ?? whole);
      const item = { card: card.id, part: partOf(selector, card), property, value: said };
      found.set(JSON.stringify(item), item);
    }
    return [...found.values()];
  } finally { await page.close(); }
}
