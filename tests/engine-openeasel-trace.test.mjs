import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { traceAssignments } from '../atelier-engine/lib/openeasel-trace.mjs';
import { match } from '../atelier-engine/lib/openeasel-match.mjs';

const load = createRequire(import.meta.url);

test('compiled writes require live script identity and mapped locations, including unreached clears', async () => {
  const entry = 'card.ts';
  const code = `const box = document.querySelector('main')!;
    window.paint = (reset: boolean) => {
      box.style.color = 'blue';
      box.style.color = 'blue';
      if (reset) {
        box.style.color = '';
      }
    };`;
  const built = await load('esbuild').build({
    stdin: { contents: code, sourcefile: entry, loader: 'ts' },
    bundle: true, write: false, sourcemap: 'external', outfile: 'card.js',
  });
  const js = built.outputFiles.find(f => f.path.endsWith('.js')).text;
  const map = JSON.parse(built.outputFiles.find(f => f.path.endsWith('.map')).text);
  const request = { source: { entry, files: { [entry]: code } }, platform: 'desktop', revision: 'test', js, map };
  const browser = await load('playwright').chromium.launch();
  try {
    const page = await browser.newPage({ offline: true });
    await page.setContent('<main></main>');
    await page.addScriptTag({ content: js });
    const run = reset => traceAssignments(page, request, () => page.evaluate(r => window.paint(r), reset));
    const first = await run(false);
    assert.equal(first.status, 'diagnostic');
    assert.equal(first.rows.length, 3);
    const ids = first.rows.map(p => p.occurrence);
    assert.deepEqual(first.reached, ids.slice(0, 2));
    assert.deepEqual(first.unreached, ids.slice(2));
    assert.equal(first.gaps.filter(g => g.reason === 'unverified style mutation').length, 3);
    assert.equal(await page.locator('main').evaluate(el => el.style.color), 'blue');
    assert.throws(() => match({ platform: 'desktop', catalog: {}, draft: first }), /invalid survey/);
    const second = await run(true);
    assert.deepEqual(second.reached, ids);
    assert.deepEqual(second.unreached, []);
    assert.equal(await page.locator('main').evaluate(el => el.style.color), '');
    await assert.rejects(traceAssignments(page, request, async () => { throw Error('interrupted'); }), /interrupted/);
    assert.deepEqual((await run(false)).reached, first.reached);
    let ran = false;
    const probe = delta => traceAssignments(page, { ...request, ...delta }, () => { ran = true; });
    await assert.rejects(probe({ platform: null }), /missing/);
    await assert.rejects(probe({ js: js + ' ' }), /exact running script/);
    await assert.rejects(probe({ map: { ...map, sourcesContent: [code + ' '] } }), /stale/);
    await assert.rejects(probe({ map: { ...map, mappings: '' } }), /incomplete/);
    await assert.rejects(probe({ map: { ...map, sources: [entry, 'repo:' + entry] } }), /stale/);
    await assert.rejects(probe({ js: js.replace('style.color', 'style.width') }), /ambiguous/);
    await page.addScriptTag({ content: js });
    await assert.rejects(probe({}), /exact running script/);
    assert.equal(ran, false);
  } finally {
    await browser.close();
  }
});
