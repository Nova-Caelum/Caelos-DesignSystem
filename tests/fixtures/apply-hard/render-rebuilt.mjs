import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// CommonJS resolution honors the NODE_PATH the pre-commit hook exports for its snapshot; bare ESM imports do not.
const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function cssFiles(folder) {
  return readdirSync(folder)
    .filter((name) => name.endsWith('.css'))
    .sort()
    .map((name) => readFileSync(path.join(folder, name), 'utf8'));
}

export async function renderRebuilt({ assembleFile, clone, output, fixtures }) {
  const assembled = JSON.parse(readFileSync(assembleFile, 'utf8'));
  const entry = path.join(output, 'assembled-page.tsx');
  const bundle = path.join(output, 'assembled-page.mjs');
  writeFileSync(entry, assembled.source);
  await build({
    entryPoints: [entry],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [path.join(clone, 'node_modules')],
    plugins: [{
      name: 'catalog-components',
      setup(context) {
        context.onResolve({ filter: /^caelos-design-system-catalog\/components\/desktop$/ }, () => ({
          path: path.join(clone, 'generated', 'components', 'desktop', 'index.ts'),
        }));
      },
    }],
  });
  const module = await import(`${pathToFileURL(bundle).href}?render=${Date.now()}`);
  const markup = renderToStaticMarkup(createElement(module.default));
  const styles = [
    readFileSync(path.join(clone, 'generated', 'tokens.css'), 'utf8'),
    ...cssFiles(path.join(clone, 'generated', 'components', 'desktop')),
    readFileSync(path.join(fixtures, 'base.css.fixture'), 'utf8'),
    ...cssFiles(path.join(clone, 'generated', 'slots')),
    readFileSync(path.join(fixtures, 'tokens.css'), 'utf8'),
    readFileSync(path.join(fixtures, 'app.css.fixture'), 'utf8'),
  ].join('\n');
  writeFileSync(path.join(output, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${styles}</style></head><body>${markup}</body></html>\n`);
}
