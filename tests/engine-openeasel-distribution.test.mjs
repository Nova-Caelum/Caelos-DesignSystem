import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { convert } from '../atelier-engine/lib/openeasel-convert.mjs';
import { generate } from '../atelier-engine/lib/openeasel-generate.mjs';
import { audit } from '../atelier-engine/lib/openeasel-audit.mjs';
import { hash } from '../atelier-engine/lib/openeasel-lint.mjs';
import { choices, quiet } from './fixtures/openeasel-portable.mjs';
import { scoped } from './fixtures/openeasel-scoped.mjs';
import { verifyDelivery } from '../atelier-engine/lib/openeasel-package.mjs';
import { extract } from '../atelier-engine/lib/openeasel-closure.mjs';
import { match } from '../atelier-engine/lib/openeasel-match.mjs';

test('source closure retains disconnected sheets, shared imports once and unresolved matches', () => {
  const input = {entry:'A.ts',files:{'A.ts':"import './theme.css';",'B.ts':"import './theme.css';",
    'theme.css':'.joined {color:#123456}', 'extra.css':'.only {color:#abcdef}'}};
  const draft = extract(input);
  assert.deepEqual(draft.entries,['A.ts','B.ts','extra.css']);
  assert.equal(draft.places.filter(x=>x.property==='color').length,2);
  assert.equal(match({draft,catalog:{},platform:'desktop'}).status,'blocked');
});

test('distribution refuses modified JS, types, CSS, trace and unsafe export names', () => {
  const input = scoped();
  const request = {ir:convert(input).ir,catalog:input.catalog,bindings:input.bindings};
  const output = generate(request);
  const verify = (candidate,name='Example') => verifyDelivery({request,output:candidate,name});
  assert.match(verify(output),/--ink-shared-title:#123456/);
  for (const file of Object.keys(output.files)) {
    const altered = structuredClone(output);
    altered.files[file]+=' ';
    altered.manifest.files[file] = hash(altered.files[file]);
    assert.throws(()=>verify(altered),/changed generated/);
  }
  const altered = structuredClone(output);
  altered.manifest.trace.pop();
  assert.throws(()=>verify(altered),/changed generated/);
  assert.throws(()=>verify(output,'Example };'));
});

test('partial native declarations cannot enter generation even with a promoted lifecycle', () => {
  const result = generate({recipe:{example:{$extensions:{'app.caelos':{
    lifecycle:'promoted',status:'partial',madeOf:['all']}}}}});
  assert.equal(result.status,'incomplete');
  assert.equal(result.gaps.length,3);
  assert.equal(result.files,undefined);
});

test('portable generation traverses parent data and records exact node, event and style identities', () => {
  const { catalog, bindings } = scoped();
  const ir = { recipe: quiet, styles:[{node:'n2', role:'{ink.shared.title}'}],
    gate:{catalog:hash(catalog),bindings:hash(bindings),parents:hash({choices}),status:'clean'} };
  const request = { catalog, ir, parents:{choices}, bindings };
  const a = generate(request);
  assert.equal(a.status, 'clean');
  const { files, manifest } = a;
  for (const [file,text] of Object.entries(files)) {
    assert.equal(manifest.files[file], createHash('sha256').update(text).digest('hex'));
  }
  assert.deepEqual(manifest.trace[1].action, choices.root.children[0].activate);
  assert.ok(files['components.js'].includes('More choices'));
  assert.match(files['components.js'],/aria-pressed/);
  assert.ok(files['components.css'].includes(manifest.trace[1].className));
  assert.equal(manifest.trace[1].key,'item.id');
  const shuffle = value => value && typeof value === 'object'
    ? Array.isArray(value) ? value.map(shuffle) : Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,shuffle(v)]))
    : value;
  assert.deepEqual(generate(shuffle(request)),a);
  assert.equal(generate({...request,parents:{}}).status,'failed');
  assert.equal(generate({...request,parents:{choices:{...choices,overrides:[]}}}).status,'failed');
  assert.throws(()=>generate({...request,parents:{},ir:{...ir,gate:{...ir.gate,parents:hash({})}}}),/missing parent/);
  assert.equal(generate({...request, catalog:{}}).files,undefined);
});

test('descriptive kind never selects code or changes the output of a base or child', () => {
  const {catalog, bindings} = scoped();
  const input = (recipe, parents) => ({ catalog, bindings, parents, ir: {
    recipe, styles: [{node:'n2', role:'{ink.shared.title}'}],
    gate:{catalog:hash(catalog),bindings:hash(bindings),parents:hash(parents),status:'clean'}
  }});
  const build = (recipe, parents) => generate(input(recipe, parents));
  for (const [recipe, parents] of [[choices, {}], [quiet, {choices}]]) {
    const baseline = build(recipe, parents);
    assert.equal(baseline.status, 'clean');
    for (const kind of ['List', 'Other', '12px', '#abc', '{ink.shared.title}']) {
      const labeled = build({...recipe,kind}, parents);
      assert.equal(labeled.status, 'clean');
      const request = input({...recipe,kind}, parents);
      assert.equal(audit({...request, type:'recipe', platform:'desktop', artifact:request.ir}).status, 'clean');
      assert.equal(audit({...request, type:'delivery', platform:'desktop', artifact:labeled}).status, 'clean');
      assert.notEqual(labeled.manifest.recipe, baseline.manifest.recipe);
      assert.deepEqual(labeled.files, baseline.files);
      assert.deepEqual(labeled.manifest.trace, baseline.manifest.trace);
    }
    assert.throws(()=>build({...recipe,kind:{template:'Button'}}, parents), /recipe.kind/);
  }
  const parent = {...choices,kind:'List'};
  assert.deepEqual(build(quiet, {choices:parent}).files, build(quiet, {choices}).files);
  assert.throws(()=>build(quiet, {choices:{...parent,kind:3}}), /recipe.kind/);
});

test('real converted public IR preserves source binding trace through generated package files', () => {
  const input = scoped();
  const result = convert(input);
  const output = generate({ ir:result.ir,catalog:input.catalog,bindings:input.bindings });
  assert.equal(output.status,'clean');
  const action = result.evidence.find(x=>x.kind==='activate');
  assert.equal(input.source.slice(action.start,action.end),'onClick={() => onSelect(item.id)}');
  const node = output.manifest.trace.find(n=>n.id===action.node);
  assert.deepEqual(node.action, {action:'onSelect',args:['item.id']});
  assert.deepEqual(node.bindings, ['/styles/0/role']);
});
