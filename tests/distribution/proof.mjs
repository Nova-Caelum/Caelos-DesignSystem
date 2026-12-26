import { idle, phone } from '../fixtures/openeasel-views.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { example, fixtureFile, prepareTypes } from './inputs.mjs';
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

function checkConsumer({cmd, consumer, checkout, output, input, pkg, info, source, imported, component}) {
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
  assert(css.includes(read(join(checkout,'generated/components/desktop/Button.css'))));
  assert(css.includes(output.files['components.css']));
  if (!imported) {
    const fixture = ':root{--ink-shared-title:' + input.catalog.ink.shared.title.$value + '}\n';
    writeFileSync(join(consumer, 'fixture-tokens.css'), fixture);
  }
  const tokenRefs = [...output.files['components.css'].matchAll(/var\((--[\w-]+)/g)].map(m => m[1]);
  const missing = sheet => tokenRefs.filter(name => !new RegExp(name+'\\s*:').test(sheet));
  const missingFromCatalog = missing(tokens);
  const role = imported ? '--paint-desktop-title' : '--ink-shared-title';
  const extra = ['hover','focus','pressed','disabled'].map(s=>'--paint-desktop-'+s);
  assert.deepEqual(missingFromCatalog,input.bindings.length === 5 ? [role,...extra] : [role]);
  assert(css.includes(output.bindings[0].selector + '{' + role + ':#123456}'));
  assert.deepEqual(missing(tokens + css),[]);
  assert.deepEqual(JSON.parse(read(join(installed,'generated/compiled/manifest.json'))), output.manifest);

  writeFileSync(join(consumer,'consumer.tsx'), `
import Practice, { AlertPermission, Button, ${component} as Named, type AlertPermissionProps, type Item, type Props } from "caelos-design-system-catalog/components/desktop";
const row: Item = { id: "one", label: "One", disabled: true };
const props: Props = { label: "Choices", items:[row], active: row.id, onSelect(id) { id.toUpperCase(); } };
const elements = [<Practice {...props}/>, <Named {...props}/>, <Button label="Legacy" variant="tonal" disabled/>];
// @ts-expect-error Item.disabled is required
const missing: Item = {id: "id",label:"text"};
// @ts-expect-error callback receives the id, never a number
const wrong = <Practice {...props} onSelect={(value: number) => {}}/>;
// @ts-expect-error the Button's variants still apply
const wrongLegacy = <Button label="Legacy" variant="invalid"/>;
const app: AlertPermissionProps["behavior"] = { onAnswer(answer) { answer satisfies "deny" | "allow"; }, onClarify(question) { question.trim(); },
  messageBox: { focus() {} } };
const alert = <AlertPermission title="Run it?" behavior={app}/>;
// @ts-expect-error the Alert does nothing without the app
const wrongAlert = <AlertPermission title="Run it?"/>;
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
import Choice, {AlertPermission, AlertQuestion, Button, ${component} as Practice} from "caelos-design-system-catalog/components/desktop";
assert.equal(Practice, Choice);
const nav = render(h(Practice,{label:"Choices",items:[{id:"one",label:"One",disabled:true},
    {id:"two",label:"Two",disabled:false}],active:"one",onSelect(){}}));
assert(nav.includes('aria-label="Choices"'));
assert(nav.includes('disabled="">One</button>') && nav.includes('>Two</button>'));
assert.equal(nav.match(/disabled/g)?.length,1);
const legacy = render(h(Button,{disabled:true,label:"Legacy"}));
assert(legacy.includes('disabled=""') && legacy.includes(">Legacy</span>"));
const app = {onAnswer(){},onAnswers(){},onClarify(){},messageBox:{focus(){}}};
const permission = render(h(AlertPermission,{title:"Run it?",behavior:app}));
assert(permission.includes('role="dialog"') && permission.includes('aria-expanded="false"'), permission);
const question = render(h(AlertQuestion,{question:[{title:"First?",answer:["One"]},{title:"Second?",answer:["Two"]}],behavior:app}));
// The second question, and the field of each question, wait out of sight.
assert.equal(question.match(/<[^>]* hidden=""[^>]*alert-question__question"/g)?.length, 1, question);
assert.equal(question.match(/<input[^>]* hidden=""/g)?.length, 2, question);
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
  broken.exports['./components/desktop'] = null;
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
    export {Button,${component} as Practice} from "caelos-design-system-catalog/components/desktop";
  `},write:false,bundle:true,platform:'browser',format:'esm',outdir:'bundle',external:['react']});
  const bundled = bundle.outputFiles.find(f => f.path.endsWith('.css')).text;
  assert(bundled.includes('.caelos-desktop-button') && bundled.includes(output.bindings[0].selector));
  assert.deepEqual(missing(bundled),[]);
  // The source entry too: it is what an app gets from the package as it is published.
  const sources = esbuild.buildSync({absWorkingDir:consumer,stdin:{ resolveDir:consumer, contents:
    'export {AlertPermission,AlertQuestion} from "caelos-design-system-catalog/components-source";'},
    write:false,bundle:true,platform:'browser',format:'esm',outdir:'sources',jsx:'automatic',external:['react'],metafile:true});
  const behaviors = Object.keys(sources.metafile.inputs).filter(file => file.includes('/src/behavior/')).length;
  assert.equal(behaviors,3);
  return {behaviors,typeChecks:['NodeNext','Bundler'], invalidExamples:4, missingFromCatalog,
    browserBundleSelfContained:true, exportMutation:'ERR_PACKAGE_PATH_NOT_EXPORTED', restored:true,
    nav:before.nav, legacy:before.legacy, fileCount:info.entryCount};
}

async function connected(checkout, run, imported, sourceOnly, interactive) {
  const load = path => import(pathToFileURL(join(checkout, path)));
  const [fixture, {hash}, {workflow}] = await Promise.all([
    load(fixtureFile(imported,interactive)), load('atelier-engine/lib/openeasel-lint.mjs'),
    load('atelier-engine/lib/openeasel-workflow.mjs')
  ]);
  const reference = interactive ? {...fixture.interactions(),input:fixture.expectedInput()} : imported ? fixture.practice() : {
    input:fixture.scoped(),run:'distribution',environment:{browser:'159.0.8154.6',fonts:'browser-default'},
    additions:[],deferrals:[],name:'Practice'
  };
  const {input} = reference;
  if (!imported) {
    input.platform = 'desktop';
    input.policy = {catalogPin:hash(input.catalog)};
  }
  if (!interactive) reference.environment.samples = [
    {id:'idle',...idle,host:{id:'one',name:'Choices',label:'One',disabled:false}},
    {id:'disabled',...phone,host:{id:'two',name:'Choices',label:'Two',disabled:true}}
  ];
  // A public catalog with the existing owner. Keep the expected output and
  // binding map outside the actual workflow request.
  const {analysis, name, deferrals} = reference;
  const job = sourceOnly ? {run:'source',name,deferrals,analysis:{...analysis,
    catalog:input.catalog,catalogPin:hash(input.catalog),additions:[]}} : reference;
  writeJson(join(run,'request.json'),{job,until:'lint'});
  const checkpoint = await workflow(run,{job,until:'lint'});
  assert.equal(checkpoint.phase,'running');
  const state = await workflow(run,{job,seq:checkpoint.seq,action:'resume'});
  assert.equal(state.restored,true);
  assert.equal(state.phase,'review',JSON.stringify(state.reason));
  if (interactive) {
    const winners = state.measure.rows.filter(row=>row.property==='color' && row.status==='winner');
    assert.deepEqual(winners.map(row=>[row.sample,row.computed]),[
      ['at599','rgb(18, 52, 86)'],['hover','rgb(18, 52, 86)'],['focus','rgb(51, 153, 102)'],
      ['pressed','rgb(170, 187, 204)'],['disabled','rgb(136, 136, 136)']
    ]);
  } else assert.deepEqual(state.measure.rows.filter(row=>row.property==="color").map(row=>row.computed),['rgb(18, 52, 86)','rgb(18, 52, 86)']);
  let catalogProof;
  if (imported) {
    const {integration, output} = state.handoff.palette;
    const {report,baseline,snapshot,requests} = integration;
    assert.equal(baseline,job.analysis.catalogPin);
    assert.equal(snapshot,input.policy.catalogPin);
    assert.equal(requests,hash(sourceOnly ? [] : job.additions));
    assert.equal(report.status,'review');
    assert.equal(report.draftCss,input.css);
    assert.equal(output.distribution,'draft');
    catalogProof = {baseline,snapshot,requests,scope:hash(integration),sourcePin:hash(job.analysis.source.files)};
    if (sourceOnly) {
      assert.equal(baseline,snapshot);
      assert.deepEqual(report.integration.additions,[]);
      assert.deepEqual(report.preparation.input,input);
      catalogProof.sourceOnly = true;
    } else {
      assert.equal(report.integration.additions.length,1);
      const [proposal] = report.integration.additions;
      assert.equal(proposal.path,job.additions[0].path);
      assert.equal(proposal.token.$extensions['app.caelos'].status,'draft');
      catalogProof.draft = proposal.path;
    }
  }
  writeJson(join(run,'handoff.json'),state.handoff);
  return {...state.handoff.palette,catalogProof,input,platform:input.platform,candidate:hash(state.handoff)};
}

export async function prove({checkout, typesRoot, work, imported=false, interactive=false, sourceOnly=false}) {
  if (interactive) sourceOnly=true;
  if (sourceOnly) imported=true;
  checkout = outsideVault(checkout);
  typesRoot = outsideVault(typesRoot);
  const run = mkdtempSync(join(outsideVault(work),'proof-'));
  console.log('Evidence at',run);
  const cmd = isolatedCommands(run);
  const build = join(run,'build');
  mkdirSync(build);
  prepareTypes(build,typesRoot);
  const source = join(build,'shadow');
  const {output, input, platform, request, candidate, name:component, catalogProof} = await connected(checkout,run,imported,sourceOnly,interactive);
  assert.equal(component,imported ? 'Choices' : 'Practice');
  const pkg = stagePackage({checkout,destination:source,output,request,name:component});
  const {info, archive} = pack(cmd,source,run,'archive');
  checkFiles(info,pkg);
  const rebuilt = join(build,'rebuilt');
  stagePackage({checkout,destination:rebuilt,...await example(checkout,imported,interactive),name:component});
  const repeat = pack(cmd,rebuilt,run,'repeat');
  assert.equal(digest(archive),digest(repeat.archive));
  const pin = localPin(cmd,source);
  const result = {platform, candidate, node:process.version, npm:cmd(run,'npm','--version'),
    typescript:createRequire(join(checkout,'package.json'))('typescript').version,
    package:info.id, files:info.entryCount, sourceManifest:digest(join(checkout,'package.json')),
    fixture:digest(join(checkout,fixtureFile(imported,interactive))),interactive,imported,catalogProof,
    sha256:digest(archive), repeatedPackIdentical:true, pin, consumers:{}};
  for (const [kind,spec] of [['tarball','file:'+archive],['pinned',pin]]) {
    const host = join(run,kind);
    mkdirSync(host);
    const isolated = isolatedCommands(host);
    const consumer = join(host,'app');
    const record = install({cmd:isolated,consumer,checkout,typesRoot,name:pkg.name,spec});
    if (kind==='tarball') assert.equal(record.integrity,info.integrity);
    result.consumers[kind] = {resolved:record.resolved,
      ...checkConsumer({cmd:isolated,consumer,checkout,output,input,pkg,info,source,imported,component})};
  }
  assert.equal(cmd(source,'git','status','--porcelain'),'');
  writeJson(join(run,'result.json'),result);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [checkout,typesRoot] = process.argv.slice(2);
  console.log(JSON.stringify(await prove({checkout,typesRoot,work:process.cwd(),
    interactive:process.env.OPENEASEL_INTERACTIONS==='1',imported:process.env.OPENEASEL_IMPORTED==='1',sourceOnly:process.env.OPENEASEL_SOURCE_ONLY==='1'}),null,2));
}
