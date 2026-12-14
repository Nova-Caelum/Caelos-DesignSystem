import {phone} from './fixtures/openeasel-views.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {observeScope} from '../atelier-engine/lib/openeasel-scope.mjs'
import {inspectControls} from '../atelier-engine/lib/openeasel-controls.mjs'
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

async function observe(page,extra='',tsx=markup,suffix='') {
  const cssText = '.box{--effect:0 1px 3px black;--unknown:red;--line:gray;padding:var(--pad);'+
    'color:var(--cycle);height:var(--missing,10px);'+suffix+'}.item{border-bottom:1px solid var(--line);flex:1 1 auto}'+
    '.other{box-shadow:var(--effect);border:1px solid var(--line)}'+extra
  const source = typeof tsx==='string' ? {entry:'tray.tsx',files:{'tray.tsx':tsx,[file]:cssText}} :
    {entry:'host.tsx',files:{...tsx,[file]:cssText}}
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

test('same-rule shorthands retain losing slots, important order and rejected source spans',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    for (const [suffix,winner] of [
      ['padding-top:7px','padding-top:7px'],
      ['padding-top:4px','padding-top:4px'],
      ['padding-top:7px!important;padding:6px','padding-top:7px!important'],
      ['padding-top:7px;padding:6px!important','padding:6px!important']
    ]) {
      const {scope:{frame,facts}} = await observe(page,'',markup,suffix+';fake-property:2')
      const find = raw=>frame.declarations.find(d=>d.raw===raw).occurrence
      const at = frame.rows.findIndex(r=>r.occurrence===find('padding:var(--pad)'))
      const top = facts[at].slots.find(s=>s.key==='padding-top')
      assert.equal(top.wins,false)
      assert.equal(top.winnerOccurrence,find(winner))
      assert.equal(facts[at].slots.filter(s=>s.wins).length,suffix.includes('padding:')?0:3)
      const rejected = frame.gaps.filter(g=>g.reason==='browser rejected declaration')
      assert.equal(rejected.length,1)
      assert.equal(rejected[0].occurrence,find('fake-property:2'))
      assert.ok(!frame.rows.some(r=>r.occurrence===rejected[0].occurrence))
      assert.ok(await page.evaluate(()=>[...document.styleSheets].every(sheet=>
        [...sheet.cssRules].every(rule=>!rule.cssText.includes('--oe-')))))
    }
  } finally {await browser.close()}
})

test('child module owners keep projected provenance and cannot inherit another file’s role',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    const child = markup.replace('return ', 'const local = t.box; return ').replace('{t.box}', '{local}')
    const inspect = async(files)=>inspectScopedRoles(await observe(page,'',files)).reports[0].results[3]
    const host = 'import { Tray } from "./tray"; export function Host(){return <Tray/>}'
    const files = {'host.tsx':host,'tray.tsx':child}
    const pad = await inspect(files)
    assert.equal(pad.assignment.component,'Tray')
    assert.equal(pad.siteFile,'tray.tsx')
    assert.deepEqual(pad.sites,[child.indexOf('t.box')])
    const other = {...files,'other.tsx':child}
    assert.equal((await inspect({...other,'host.tsx':'import "./other";'+host})).reason,'ambiguous')
    assert.equal((await inspect({...other,'host.tsx':'import type {Tray as Other} from "./other";'+host})).siteFile,'tray.tsx')
    for (const attr of ['{...props}', 'className="other"']) {
      const overridden = child.replace('{local}', '{local} '+attr)
      assert.equal((await inspect({...files,'tray.tsx':overridden})).reason,'binding')
    }
  } finally {await browser.close()}
})

test('installed layers and nested conditions preserve browser priority and registration uncertainty',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    const {request,config} = await observe(page,'',markup,'opacity:var(--fade)')
    const text = '@layer first, second;'+
      '@property --fade { syntax:"<number>"; inherits:false; initial-value:1 }'+
      '@layer first { main { --fade:0.5; @supports (display:grid) {'+
      ' --pad:7px!important; padding-top:19px!important } } }'+
      '@layer second { main { --pad:11px!important; padding-top:12px!important; padding-left:15px } }'
    await page.locator('style').first().evaluate((node,value)=>node.textContent=value,text)
    const installed = {...config,styles:[{file:'layers.css',text}]}
    const read = ()=>page.locator('main').evaluate(n=>[getComputedStyle(n).paddingTop,getComputedStyle(n).paddingLeft])
    const before = await read()
    assert.deepEqual(before,['19px','7px'])
    const {facts,frame} = await observeScope(page,request,installed)
    const fact = key=>facts[frame.rows.findIndex(r=>frame.declarations.find(
      d=>d.occurrence===r.occurrence).property===key)]
    const pad = fact('padding')
    assert.equal(pad.aliases[0].value,'7px')
    assert.deepEqual(pad.slots.filter(s=>!s.wins).map(s=>s.key),['padding-top'])
    assert.equal(fact('opacity').aliases,null)
    assert.deepEqual(await read(),before)
    await assert.rejects(()=>observeScope(page,request,config),/exact isolated/)
  } finally {await browser.close()}
})

test('installed controls include untouched mounts and honor logical sides across directions',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    const {request,config} = await observe(page,'.item{padding-left:var(--unit)}')
    const text = installed+'.kit-button{padding-inline-start:var(--unit);padding-inline-end:var(--unit)}'
    await page.locator('style').first().evaluate((node,value)=>node.textContent=value,text)
    const installation = {...config,styles:[{file:'kit.css',text}]}
    await page.locator('main').evaluate(el=>{
      const extra = el.firstElementChild.cloneNode(true)
      extra.className = 'kit-button kit-button--flat'
      extra.disabled = true
      el.append(extra)
    })
    const replay = {runtime:{files:['tray.tsx',file]},platform:'mobile',closure:{inventory:{occurrences:[]}}}
    for (const dir of ['ltr','rtl']) {
      await page.locator('main').evaluate((el,dir)=>el.dir=dir,dir)
      const scope = await observeScope(page,request,installation)
      const mounts = inspectControls(replay,[scope],catalog)
      assert.equal(mounts.length,2)
      const [mixed,shared] = mounts
      assert.deepEqual(mixed.candidates[0].variants,['flat'])
      assert.ok(mixed.reasons.includes('recipe platform'))
      assert.equal(mixed.overrides.length,1)
      assert.equal(mixed.overrides[0].winningKey,'padding-left')
      assert.equal(mixed.overrides[0].roots[0].key,'padding-inline-'+(dir==='ltr'?'start':'end'))
      assert.deepEqual(shared.overrides,[])
      assert.deepEqual(scope.frame.controls[1].pseudo,['disabled'])
      const legacy = structuredClone(scope)
      delete legacy.frame.controls
      assert.ok(inspectControls(replay,[legacy],catalog).every(m=>m.reasons.includes('missing observation')))
      const controls = scope.frame.controls
      const slot = controls[0].roots.flatMap(r=>r.slots).find(s=>s.occurrence)
      slot.occurrence = 'foreign'
      assert.throws(()=>inspectControls(replay,[scope],catalog),/foreign installed winner/)
      controls.shift()
      assert.throws(()=>inspectControls(replay,[scope],catalog),/installed mount mismatch/)
    }
  } finally {await browser.close()}
})

test('selector coverage separates host, media, unsupported and live direct input states',async()=>{
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    const fixture = await observe(page,
      '@media (min-width:600px){.item{margin:1px}}.item:hover,.item:active{background:red}'+
      '.item::before{content:"ok"}.box:hover .item{height:20px}')
    const {request,config,scope} = fixture
    const reasons = s=>s.frame.presence.slice(-4).map(row=>row.reason)
    assert.deepEqual(reasons(scope),['inactive-media','absent','unknown','absent'])
    await page.evaluate(name=>{
      const host = document.createElement('div')
      host.className = name
      document.body.append(host)
    },config.modules[file].other)
    await page.setViewportSize({width:phone.height,height:phone.width})
    await page.locator('button').hover()
    const observeNow = ()=>observeScope(page,request,config)
    const hover = await observeNow()
    assert.deepEqual(reasons(hover),['in-root','in-root','unknown','in-root'])
    assert.deepEqual(hover.frame.presence.slice(-6,-4).map(({reason,outside})=>[reason,outside]),
      [['outside-root',1],['outside-root',1]])
    const match = s=>{
      const result = inspectScopedRoles({...fixture,folder:job(),scopes:[s]}).reports[0].results
      const at = index=>result.find(row=>row.occurrence===s.frame.declarations.at(index).occurrence)
      assert.equal(at(-1).reason,'state')
      return at(-3).assignment.states
    }
    assert.deepEqual(match(hover),[':hover'])
    await page.mouse.down()
    const held = await observeNow()
    await page.mouse.up()
    assert.deepEqual(match(held),[':hover',':active'])
    await page.mouse.move(phone.height-1,phone.width-1)
    assert.equal(reasons(await observeNow())[1],'absent')
    const keyboard = await observe(page,'.item:focus-visible{outline:none}.item:focus{color:red}')
    await page.keyboard.press('Tab')
    const focused = await observeScope(page,keyboard.request,keyboard.config)
    const report = inspectScopedRoles({...keyboard,folder:job(),scopes:[focused]}).reports[0]
    const focusStates = report.results.flatMap(r=>r.assignment?.states??[])
    assert.deepEqual(focusStates,[':focus-visible',':focus'])
    assert.equal(report.results.find(r=>r.assignment?.states?.includes(':focus-visible'))
      .assignment.role,'focus-outline-suppression')
    await page.keyboard.press('Tab')
    const blurred = await observeScope(page,keyboard.request,keyboard.config)
    assert.deepEqual(blurred.frame.presence.slice(-2).map(row=>row.reason),['absent','absent'])
  } finally { await browser.close() }
})
