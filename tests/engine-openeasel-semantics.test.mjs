import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dirname} from 'node:path';
import {createRequire} from 'node:module';
import {generate} from '../atelier-engine/lib/openeasel-generate.mjs';
import {audit} from '../atelier-engine/lib/openeasel-audit.mjs';
import {hash} from '../atelier-engine/lib/openeasel-lint.mjs';
import {scoped} from './fixtures/openeasel-scoped.mjs';
import {choices} from './fixtures/openeasel-portable.mjs';
const require = createRequire(import.meta.url);

function example() {
  const {catalog,bindings} = scoped();
  const recipe = structuredClone(choices);
  const [button] = recipe.root.children;
  recipe.root = {tag:'div',id:'commands',role:'group',name:'label',children:[
    {tag:'h4',id:'heading',text:{literal:'Navigation'}},
    {tag:'kbd',id:'hint',text:{literal:'Tab'}},
    {tag:'span',id:'ornament',decorative:true,text:{literal:'Diamond'}},
    button,
  ]};
  return {catalog,bindings,ir:{recipe,styles:[{node:'n2',role:'{ink.shared.title}'}],
    gate:{catalog:hash(catalog),bindings:hash(bindings),status:'clean'}}};
}

test('group, heading, keyboard hint and decorative text survive generation and independent delivery audit', async () => {
  const request = example();
  const output = generate(request);
  const inspect = artifact => audit({...request,type:'delivery',platform:'desktop',artifact});
  assert.equal(output.status,'clean');
  assert.equal(inspect(output).status,'clean');
  const js = output.files['components.js'];
  for (const [from,to] of [['"role": "group"','"role": "button"'],['"aria-hidden": true','"aria-hidden": false'],
    ['"h4"','"span"'],['"kbd"','"code"']]) {
    const copy = structuredClone(output);
    const changed = js.replace(from,to);
    assert.notEqual(changed,js);
    copy.files['components.js'] = changed;
    copy.manifest.files['components.js'] = hash(changed);
    const result = inspect(copy);
    assert.equal(result.status,'failed');
    const field = from.includes('role') ? 'role' : from.includes('aria-hidden') ? 'aria-hidden' : 'tag';
    assert.ok(result.findings.some(f=>f.rule==='output-'+field));
  }
  const {chromium} = require('playwright');
  const bundle = require('esbuild').buildSync({stdin:{resolveDir:dirname(require.resolve('react/package.json')),contents:js+
    `import {createRoot} from 'react-dom/client';
    window.calls=[];
    createRoot(document.querySelector('main')).render(h(Component,{label:'Map tools',
      items:[{name:'Pan',id:'p'},{name:'Zoom',id:'z',disabled:true}],onSelect:key=>window.calls.push(key)}));`},
    write:false,bundle:true}).outputFiles[0].text;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({offline:true});
    page.setDefaultTimeout(3000);
    await page.setContent('<main></main>');
    await page.addScriptTag({content:bundle});
    const group = page.getByRole('group',{name:'Map tools'});
    await group.getByRole('heading',{name:'Navigation',level:4}).waitFor();
    assert.equal(await group.locator('kbd').textContent(),'Tab');
    assert.equal(await group.getByText('Diamond').isVisible(),true);
    assert.doesNotMatch(await group.ariaSnapshot(),/Diamond/);
    await group.getByRole('button',{name:'Pan'}).click();
    const zoom = group.getByRole('button',{name:'Zoom'});
    assert.equal(await zoom.isDisabled(),true);
    await zoom.evaluate(el=>el.click());
    assert.deepEqual(await page.evaluate(()=>window.calls),['p']);
  } finally { await browser.close(); }
});

test('delivery audit detects a removed nested heading name guard', () => {
  const request = example();
  const heading = request.ir.recipe.root.children[0];
  delete heading.text;
  heading.children = [{tag:'span',id:'word',text:'label'}];
  const artifact = generate(request);
  const inspect = () => audit({...request,type:'delivery',platform:'desktop',artifact});
  assert.equal(inspect().status,'clean');
  const js = artifact.files['components.js'];
  const changed = js.replace('label(p["label"], "word")','p["label"]');
  assert.notEqual(changed,js);
  artifact.files['components.js'] = changed;
  artifact.manifest.files['components.js'] = hash(changed);
  assert.ok(inspect().findings.some(f=>f.rule==='output-content'));
});

test('group needs a name and decorative markers cannot mask controls or content trees', () => {
  for (const mutate of [
    ...[
      {text:{literal:'Never'},when:{literal:false}},
      {text:{literal:'Maybe'},repeat:'items',key:'item.id'},
      {text:'active'},
    ].map(optional=>root=>{
      const heading=root.children[0];
      delete heading.text;
      heading.children=[root.children.splice(2,1)[0],{tag:'span',id:'maybe',...optional}];
    }),
    ...['h1','h2','h3','h4'].map(tag=>root=>{
      const heading = root.children[0];
      delete heading.text;
      heading.tag=tag;
      const [ornament] = root.children.splice(2,1);
      heading.children=tag==='h4' ? [ornament] : [{tag:'span',id:'wrap',children:[ornament]}];
    }),
    root=>delete root.name, root=>root.role='dialog', root=>root.tag='nav',
    root=>root.children[3].decorative=true, root=>root.children[2].name='label',
    root=>root.children[2].decorative='true', root=>root.children[2].text='label',
    root=>{delete root.children[2].text; root.children[2].children=[root.children.pop()];},
    root=>{delete root.children[0].text; root.children[0].children=[{tag:'div',id:'nested'}];},
  ]) {
    const request = example();
    mutate(request.ir.recipe.root);
    assert.throws(()=>generate(request),/portable:/);
  }
});
