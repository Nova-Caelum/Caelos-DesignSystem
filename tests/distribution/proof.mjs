import { idle, phone } from '../fixtures/openeasel-views.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { example, prepareTypes } from './inputs.mjs';
import { install, isolatedCommands, localPin, pack } from './offline.mjs';
import { outsideVault, stagePackage } from '../../atelier-engine/lib/openeasel-package.mjs';

const read = file => readFileSync(file,'utf8');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const writeJson = (file, data) => writeFileSync(file,JSON.stringify(data,null,2)+'\n');

function checkFiles(info, pkg) {
  const files = info.files.map(file => './'+file.path);
  for (const value of Object.values(pkg.exports)) {
    for (const target of typeof value === 'string' ? [value] : Object.values(value)) {
      assert(target.endsWith('*') ? files.some(file => file.startsWith(target.slice(0,-1))) :
        files.includes(target), 'missing packed target '+target);
    }
  }
}

function checkConsumer({cmd, consumer, checkout, output, input, pkg, info, source}) {
  const installed = join(consumer, 'node_modules', pkg.name);
  for (const {path} of info.files) {
    assert.equal(digest(join(installed, path)), digest(join(source,path)), path);
  }
  for (const [name, text] of Object.entries(output.files)) {
    assert.equal(read(join(installed, 'generated/compiled/scoped', name)), text);
  }
  const tokens = read(join(installed, 'generated/tokens.css'));
  assert.equal(tokens, read(join(checkout,'generated/tokens.css')));
  const css = read(join(installed, 'generated/components.css'));
  assert(css.includes(read(join(checkout,'generated/components/Button.css'))));
  assert(css.includes(output.files['components.css']));
  const fixture = ':root{--ink-shared-title:' + input.catalog.ink.shared.title.$value + '}\n';
  writeFileSync(join(consumer, 'fixture-tokens.css'), fixture);
  const tokenRefs = [...output.files['components.css'].matchAll(/var\((--[\w-]+)/g)].map(m => m[1]);
  const missing = sheet => tokenRefs.filter(name => !new RegExp(name+'\\s*:').test(sheet));
  const missingFromCatalog = missing(tokens);
  assert.deepEqual(missingFromCatalog,['--ink-shared-title']);
  assert.deepEqual(missing(tokens + css),[]);
  assert.deepEqual(JSON.parse(read(join(installed,'generated/compiled/manifest.json'))), output.manifest);

  writeFileSync(join(consumer,'consumer.tsx'), `
import { Button, type Props } from "caelos-design-system-catalog";
import Practice, { Practice as Named, type Item } from "caelos-design-system-catalog/components";
const row: Item = { id: "one", label: "One", disabled: true };
const props: Props = { label: "Choices", items:[row], active: row.id, onSelect(id) { id.toUpperCase(); } };
const elements = [<Practice {...props}/>, <Named {...props}/>, <Button variant="tonal" disabled>Legacy</Button>];
// @ts-expect-error Item.disabled is required
const missing: Item = {id: "id",label:"text"};
// @ts-expect-error callback receives the id, never a number
const wrong = <Practice {...props} onSelect={(value: number) => {}}/>;
// @ts-expect-error former Button variant union still applies
const wrongLegacy = <Button variant="invalid"/>;
`);
  const tsc = join(checkout,'node_modules/typescript/bin/tsc');
  for (const mode of ['NodeNext','Bundler']) {
    cmd(consumer,process.execPath,tsc,'--noEmit','--strict','--noUncheckedSideEffectImports','--jsx','react-jsx',
      '--module',mode === 'NodeNext' ? mode : 'ESNext','--moduleResolution',mode,'--target','ES2022','consumer.tsx');
  }

  writeFileSync(join(consumer,'ssr.mjs'), `
import assert from "node:assert/strict";
import {createElement as h} from "react";
import {renderToStaticMarkup as render} from "react-dom/server";
import {Button, Practice} from "caelos-design-system-catalog";
import Choice, {Button as SubButton} from "caelos-design-system-catalog/components";
assert.equal(SubButton, Button);
assert.equal(Practice, Choice);
const nav = render(h(Practice,{label:"Choices",items:[{id:"one",label:"One",disabled:true},
    {id:"two",label:"Two",disabled:false}],active:"one",onSelect(){}}));
assert(nav.includes('aria-label="Choices"'));
assert(nav.includes('disabled="">One</button>') && nav.includes('>Two</button>'));
assert.equal(nav.match(/disabled/g)?.length,1);
const legacy = render(h(Button,{disabled:true},"Legacy"));
assert(legacy.includes('data-state="disabled"') && legacy.includes(">Legacy</span>"));
console.log(JSON.stringify({nav,legacy,tokens:import.meta.resolve("caelos-design-system-catalog/tokens.css"),
  components:import.meta.resolve("caelos-design-system-catalog/components.css")}));
`);
  const render = () => JSON.parse(cmd(consumer, process.execPath,'ssr.mjs'));
  const before = render();
  assert(before.nav.includes('class="' + output.bindings[0].selector.slice(1) + '"'));
  for (const key of ['components','tokens']) {
    assert.equal(before[key], pathToFileURL(join(installed,'generated',key+'.css')).href);
  }
  const installedManifest = join(installed, 'package.json');
  const original = read(installedManifest);
  const broken = JSON.parse(original);
  broken.exports['./components'] = null;
  try {
    writeJson(installedManifest,broken);
    const failure = cmd(consumer,process.execPath,'--input-type=module','-e',
      'await import("./ssr.mjs").catch(error => console.log(error.code))');
    assert.equal(failure,'ERR_PACKAGE_PATH_NOT_EXPORTED');
  } finally { writeFileSync(installedManifest,original); }
  assert.deepEqual(render(),before);

  const esbuild = createRequire(join(checkout,'package.json'))('esbuild');
  const bundle = esbuild.buildSync({absWorkingDir:consumer,stdin:{ resolveDir:consumer, contents:`
    import "caelos-design-system-catalog/tokens.css";
    export {Button,Practice} from "caelos-design-system-catalog/components";
  `},write:false,bundle:true,platform:'browser',format:'esm',outdir:'bundle',external:['react']});
  const bundled = bundle.outputFiles.find(f => f.path.endsWith('.css')).text;
  assert(bundled.includes('.caelos-controls-shared-button') && bundled.includes(output.bindings[0].selector));
  assert.deepEqual(missing(bundled),[]);
  return {typeChecks:['NodeNext','Bundler'], invalidExamples:3, missingFromCatalog,
    browserBundleSelfContained:true, exportMutation:'ERR_PACKAGE_PATH_NOT_EXPORTED', restored:true,
    nav:before.nav, legacy:before.legacy, fileCount:info.entryCount};
}

async function connected(checkout, run) {
  const load = path => import(pathToFileURL(join(checkout, path)));
  const [{scoped}, {hash}, {workflow}] = await Promise.all([
    load('tests/fixtures/openeasel-scoped.mjs'), load('atelier-engine/lib/openeasel-lint.mjs'),
    load('atelier-engine/lib/openeasel-workflow.mjs')
  ]);
  const input = scoped();
  input.platform = 'desktop';
  input.policy = {catalogPin:hash(input.catalog)};
  const environment = {browser:'159.0.8154.6',fonts:'browser-default',samples:[
    {id:'idle',...idle,host:{id:'one',name:'Choices',label:'One',disabled:false}},
    {id:'disabled',...phone,host:{id:'two',name:'Choices',label:'Two',disabled:true}}
  ]};
  const job = {input,run:'distribution',environment,additions:[],deferrals:[],name:'Practice'};
  writeJson(join(run,'request.json'),{job,until:'lint'});
  const checkpoint = await workflow(run,{job,until:'lint'});
  assert.equal(checkpoint.phase,'running');
  const state = await workflow(run,{job,seq:checkpoint.seq,action:'resume'});
  assert.equal(state.phase,'review',JSON.stringify(state.reason));
  assert.deepEqual(state.measure.rows.filter(row=>row.property==="color").map(row=>row.computed),['rgb(18, 52, 86)','rgb(18, 52, 86)']);
  writeJson(join(run,'handoff.json'),state.handoff);
  return {...state.handoff.palette,input,platform:input.platform,candidate:hash(state.handoff)};
}

export async function prove({checkout, typesRoot, work}) {
  checkout = outsideVault(checkout);
  typesRoot = outsideVault(typesRoot);
  const run = mkdtempSync(join(outsideVault(work),'proof-'));
  console.log('Evidence at',run);
  const cmd = isolatedCommands(run);
  const build = join(run,'build');
  mkdirSync(build);
  prepareTypes(build,typesRoot);
  const source = join(build,'shadow');
  const {output, input, platform, request, candidate} = await connected(checkout,run);
  const pkg = stagePackage({checkout,destination:source,output,request,name:'Practice'});
  const {info, archive} = pack(cmd,source,run,'archive');
  checkFiles(info,pkg);
  const rebuilt = join(build,'rebuilt');
  stagePackage({checkout,destination:rebuilt,...await example(checkout),name:'Practice'});
  const repeat = pack(cmd,rebuilt,run,'repeat');
  assert.equal(digest(archive),digest(repeat.archive));
  const pin = localPin(cmd,source);
  const result = {platform, candidate, node:process.version, npm:cmd(run,'npm','--version'),
    typescript:createRequire(join(checkout,'package.json'))('typescript').version,
    package:info.id, files:info.entryCount, sourceManifest:digest(join(checkout,'package.json')),
    fixture:digest(join(checkout,'tests/fixtures/openeasel-scoped.mjs')),
    sha256:digest(archive), repeatedPackIdentical:true, pin, consumers:{}};
  for (const [kind,spec] of [['tarball','file:'+archive],['pinned',pin]]) {
    const host = join(run,kind);
    mkdirSync(host);
    const isolated = isolatedCommands(host);
    const consumer = join(host,'app');
    const record = install({cmd:isolated,consumer,checkout,typesRoot,name:pkg.name,spec});
    if (kind==='tarball') assert.equal(record.integrity,info.integrity);
    result.consumers[kind] = {resolved:record.resolved,
      ...checkConsumer({cmd:isolated,consumer,checkout,output,input,pkg,info,source})};
  }
  assert.equal(cmd(source,'git','status','--porcelain'),'');
  writeJson(join(run,'result.json'),result);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [checkout,typesRoot] = process.argv.slice(2);
  console.log(JSON.stringify(await prove({checkout,typesRoot,work:process.cwd()}),null,2));
}
