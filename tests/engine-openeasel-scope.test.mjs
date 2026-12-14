import {phone} from './fixtures/openeasel-views.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {observeScope} from '../atelier-engine/lib/openeasel-scope.mjs'
import {inspectScopedRoles} from '../atelier-engine/lib/openeasel-match.mjs'
import {capture,evaluateDeclarations,improvedDeclarations,sha} from '../atelier-engine/lib/openeasel-improve.mjs'
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs'

const load = createRequire(import.meta.url)
const cache = join(dirname(dirname(load.resolve('typescript/package.json'))),'.cache','scope')
function job() {
  mkdirSync(cache,{recursive:true})
  return mkdtempSync(join(cache,'run-'))
}

const file = 'tray.module.css'
const markup = 'import t from "./tray.module.css"; export function Tray(){return '+
  '<main className={t.box} data-part="tray"><button className={`${t.item} kit-button kit-button--flat`} '+
  'onClick={open}>Open</button></main>}'
const catalog = {controls:{shared:{button:{$extensions:{'app.caelos':{
  kind:'button',statePaints:{flat:{}}}}}}}}
const installed = ':root{--unit:4px;--pad:var(--unit);--cycle:var(--cycle)}'+
  'main{--unit:9px}.kit-button{display:flex}.kit-button--flat{color:red}'+
  'main .kit-button{flex-shrink:0}@media(min-width:600px){main{--pad:var(--unit)}}'
const styles = [{file:'kit.css',text:installed}]

async function observe(page,extra='',tsx=markup) {
  const cssText = '.box{--effect:0 1px 3px black;--unknown:red;--line:gray;padding:var(--pad);'+
    'color:var(--cycle);height:var(--missing,10px)}.item{border-bottom:1px solid var(--line);flex:1 1 auto}'+
    '.other{box-shadow:var(--effect);border:1px solid var(--line)}'+extra
  const source = {entry:'tray.tsx',files:{'tray.tsx':tsx,[file]:cssText}}
  const build = await load('esbuild').build({entryPoints:[file],bundle:true,write:false,
    sourcemap:'external',outfile:'tray.css',plugins:[{name:'fixture',setup(api){
      api.onResolve({filter:/.*/},()=>({path:file,namespace:'repo'}))
      api.onLoad({filter:/.*/},()=>({contents:cssText,loader:'local-css'}))
    }}]})
  const css = build.outputFiles.find(f=>f.path.endsWith('.css')).text
  const map = JSON.parse(build.outputFiles.find(f=>f.path.endsWith('.map')).text)
  const [box,item,other] = [...css.matchAll(/\.([\w-]+) \{/g)].map(m=>m[1])
  const modules = {[file]:{box,item,other}}
  await page.setContent('<!doctype html><style>'+installed+'</style><style id="local">'+css+
    '</style><main class="'+box+'" data-part="tray"><button class="'+item+
    ' kit-button kit-button--flat">Open</button></main>')
  const request = {source,css,map,platform:'mobile',revision:'one',root:'main',sheet:'#local',sample:'narrow'}
  const config = {modules,styles,platform:'mobile',revision:'one'}
  const scope = await observeScope(page,request,config)
  return {scope,request,config,source,scopes:[scope],folder:job(),catalog}
}

test('isolated mounted Match distinguishes installed scope, kit family, cascade and inactive consumers',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    const fixture = await observe(page)
    const {request,config,folder,scope} = fixture
    const run = (changes={})=>inspectScopedRoles({...fixture,...changes})
    const batch = run()
    const [shadow,unknown,line,pad,cycle,fallback,border,flex] = batch.reports[0].results
    assert.equal(shadow.assignment.role,'shadow-token')
    assert.equal(shadow.consumers.length,1)
    assert.equal(line.assignment.role,'divider-token')
    assert.equal(unknown.reason,'purpose')
    assert.equal(cycle.reason,'alias')
    assert.equal(fallback.reason,'alias')
    assert.deepEqual(pad.aliases.map(a=>a.computed),['4px','4px'])
    assert.equal(pad.assignment.component,'Tray')
    assert.equal(border.assignment.action,'open')
    assert.equal(border.assignment.owner,file)
    assert.equal(border.recipeHint.component,'controls.shared.button')
    assert.equal(flex.assignment.cascade,'partial')
    assert.equal(flex.slots.find(s=>!s.wins).key,'flex-shrink')
    assert.equal(flex.catalog.candidates.length,0)
    const groups = capture(folder,[])
    assert.deepEqual(run(),batch)
    assert.deepEqual(groups,capture(folder,[]))
    assert.ok(groups.every(g=>g.state==='needs-evidence'))
    assert.equal(groups.find(g=>g.owner==='catalog').observations.deferral,8)
    assert.equal(groups.find(g=>g.cause==='alias').observations.failure,2)
    assert.equal(run({catalog:{}}).reports[0].results.at(-1).reason,'control')
    assert.throws(()=>run({scopes:[scope,scope]}),/duplicate/)
    assert.throws(()=>run({source:{}}),/stale/)
    const stale = structuredClone(scope)
    stale.facts[0].visible = false
    assert.throws(()=>run({scopes:[stale]}),/stale/)
    await assert.rejects(observeScope(page,request,{...config,platform:'desktop'}),/mismatch/)
    await assert.rejects(observeScope(page,request,{...config,styles:[]}),/exact/)
    await page.setViewportSize({width:phone.height,height:phone.width})
    const wide = await observeScope(page,{...request,sample:'wide'},config)
    const widePad = run({scopes:[wide]}).reports[0].results[3]
    assert.deepEqual(widePad.aliases.map(a=>a.computed),['9px','9px'])
    assert.equal(await page.locator('main').evaluate(el=>getComputedStyle(el).padding),'9px')
    assert.ok(await page.evaluate(()=>[...document.styleSheets].every(sheet=>
      [...sheet.cssRules].every(rule=>!rule.cssText.includes('--oe-')))))
    const conflict = await observe(page,'.other{color:var(--effect)}')
    assert.equal(run(conflict).reports[0].results[0].reason,'purpose')
    const shadowed = await observe(page,'',markup.replace('Tray()', 'Tray(t)'))
    assert.ok(run(shadowed).reports[0].results.every(r=>r.reason==='binding'||r.reason==='alias'))
    const two = await observe(page,'',markup+' function Second(){return <main className={t.box}/>}')
    assert.equal(run(two).reports[0].results[0].reason,'ambiguous')
    assert.equal(capture(two.folder,[]).find(g=>g.cause==='ambiguous').observations.ambiguous,4)
  } finally { await browser.close() }
})

test('review catches equal-value wrong owners, dropped samples and regression on rollback',()=>{
  const folder = job()
  const truth = {sample:'one',ordinal:0,owner:'layout',role:'inset',value:'1px'}
  const reference = JSON.stringify([{id:'x',apps:[truth]}])
  const evaluate = (batch,raw=reference)=>evaluateDeclarations(folder,batch,raw,sha(raw))
  function predict(owner,observation='fixed') {
    const version = sha(owner)
    const reports = [{observation,catalogPin:'fixed',results:[{sample:'one',ordinal:0,
      occurrence:'x',assignment:{owner,role:'inset',value:'1px'}}]}]
    return {reports,version,pin:hash({reports,version})}
  }
  const wrong = evaluate(predict('other'))
  const fixed = evaluate(predict('layout'))
  assert.ok(improvedDeclarations(wrong,fixed))
  assert.ok(!improvedDeclarations(fixed,wrong))
  assert.ok(!improvedDeclarations(wrong,evaluate(predict('layout','changed'))))
  assert.equal(capture(folder,[])[0].observations['false-match'],1)
  assert.throws(()=>evaluate({...predict('other'),pin:fixed.pin}),/stale/)
  assert.throws(()=>evaluate(predict('other'),'[]'),/incomplete/)
  assert.throws(()=>evaluate(predict('other'),reference.replace('one','two')),/changed/)
  assert.throws(()=>evaluateDeclarations(folder,predict('other'),reference,sha('other')),/changed/)
})
