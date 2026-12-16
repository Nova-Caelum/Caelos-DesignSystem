import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readRegion } from '../../atelier-engine/lib/openeasel-region.mjs';
const require = createRequire(import.meta.url);
export const baseline = JSON.parse(readFileSync(new URL('./atelier-engine/openeasel-source.json', import.meta.url)));
export const list = {
  "repo": "Lintahlo-001/Lintahlo-001.github.io",
  "path": "src/App.jsx",
  "revision": "fc83e89d1df79581f07334c7bc55b72653aa5bdf",
  "blob": "180f133f762e2654035cca08cdb8f580d01ecebd"
};

// Independently authored practice inputs for offline CI. A pinned replay checks both original regions.
const actions = `<nav aria-label={label}>{items.map(item =>
  <button type="button" key={item.id} title={item.hint} disabled={item.disabled}
    aria-current={active === item.id ? 'page' : undefined}
    onClick={() => onSelect(item.id)}>{item.label}</button>
)}</nav>`;
const labels = '<ul>{navItems.map(item => <li key={item.id}>{item.label}</li>)}</ul>';

export function pinned(source, blob) {
  const actual = createHash('sha1').update('blob ' + Buffer.byteLength(source) + '\0').update(source).digest('hex');
  if (actual !== blob) throw new Error('unexpected source revision');
  return source;
}

export function practice(first = actions, second = labels) {
  return [
    readRegion(first, { id: 'actions', offset: first.indexOf('<nav') }, 'desktop'),
    readRegion(second, { id: 'labels', offset: second.indexOf('<ul>'), collection: 'navItems' }, 'desktop'),
  ];
}

export async function observe(source, css = '', readOnly = false, colors = false) {
  const { chromium } = require('playwright')
  const { buildSync } = require('esbuild')
  const build = buildSync({
    stdin: { contents: source + `
      import { createRoot } from 'react-dom/client'
      import { flushSync } from 'react-dom'
      const root = createRoot(document.querySelector('main'))
      window.events = []
      window.mount = items => flushSync(() => root.render(<Subject
        items={items} active="a" label="Views" onSelect={id => window.events.push(id)} />))
    `, resolveDir: fileURLToPath(new URL('../../atelier-engine/lib/', import.meta.url)), loader: 'jsx' },
    jsx: 'automatic', bundle: true, write: false
  })
  const browser = await chromium.launch()
  try {
    const [width, height] = baseline.viewport
    const page = await browser.newPage({ viewport: { width, height } })
    await page.route('**/*', route => route.abort())
    page.setDefaultTimeout(2500)
    await page.setContent('<main></main>')
    if (css) await page.addStyleTag({ content: css })
    const errors = []
    page.on('pageerror', error => errors.push(error))
    await page.addScriptTag({ content: build.outputFiles[0].text })
    const frames = []
    for (const order of [['a','b','c'], ['b','a','c']]) {
      await page.evaluate(ids => window.mount(ids.map(id => ({
        id, label: id.toUpperCase(), hint: 'View ' + id, disabled: id === 'c'
      }))), order)
      if (readOnly) {
        frames.push(await page.getByRole('listitem').allTextContents())
        continue
      }
      const buttons = page.getByRole('button')
      for (const button of await buttons.all()) {
        if (!await button.isVisible()) throw new Error('hidden button')
      }
      const controls = await buttons.evaluateAll(nodes => nodes.map(n => [n.textContent,n.disabled]))
      await page.getByRole('button', { name: 'B', exact: true }).click()
      const click = await page.evaluate(() => window.events.splice(0))
      const c = page.getByRole('button', { name: 'C', exact: true })
      const { x, y, width, height } = await c.boundingBox()
      if (!await c.evaluate(node => {
        const box = node.getBoundingClientRect()
        return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })) throw new Error('disabled button is obscured')
      await page.mouse.click(x + width / 2, y + height / 2)
      const disabledClick = await page.evaluate(() => window.events.splice(0))
      const frame = { order, controls, click, disabledClick }
      if (colors) frame.colors = await buttons.evaluateAll(nodes => nodes.map(n => getComputedStyle(n).color))
      frames.push(frame)
    }
    if (errors.length) throw errors[0]
    return { chromium: browser.version(), frames }
  } finally { await browser.close() }
}
