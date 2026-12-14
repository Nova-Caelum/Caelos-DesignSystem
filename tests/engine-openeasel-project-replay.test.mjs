import {projectElements} from '../atelier-engine/lib/openeasel-elements.mjs'
import {inspectControls} from '../atelier-engine/lib/openeasel-controls.mjs'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {analyzeProject} from '../atelier-engine/lib/openeasel-apply.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs'
import {extract, runtimeScope} from '../atelier-engine/lib/openeasel-closure.mjs'
import {projectedSites} from '../atelier-engine/lib/openeasel-inventory.mjs'
import {replayProject} from '../atelier-engine/lib/openeasel-convert.mjs'

const host = 'import {Box as Card} from "./box"; const events={onClick:()=>go()}; <Card title="Sample" {...events}/>'
const child = 'import m from "./box.module.css"; export function Box({title,...rest}){return <div className={m.box} {...rest}>{title}</div>}'
const css = '.box{display:flex;color:var(--sys-color-text-primary);bad-key:invalid}.unused{display:none}'
function fixture(app=host,view=child) {
  return {entry:'host.tsx', files:{'host.tsx':app,'box.tsx':view,'box.module.css':css},
    modules:{'box.module.css':{box:'box',unused:'unused'}}}
}

test('projected event props require one caller without escapes or possible class overrides',()=>{
  const read = src=>[...projectedSites(src,Object.keys(src.files)).values()]
  const src = fixture()
  const [proof] = read(src)
  assert.equal(proof.spread.file,'box.tsx')
  assert.equal(host.slice(proof.caller.start,proof.caller.end),'<Card title="Sample" {...events}/>')
  assert.ok(extract(src).gaps.some(g=>g.reason==='dynamic spread'))
  for (const app of [
    host+'; <Card/>', host+'; consume(Card)', host+'; events.className = "x"',
    host+'; leak({events})', host.replace('title=', 'className='),
    host.replace('onClick', 'style'),host.replace('()=>go()', 'handler'),
    host.replace('{...events}', '{...unknown}'),host.replace('const events','let events'),
    host.replace('const events','export const events')
  ]) assert.deepEqual(read(fixture(app)),[],app)
  for (const code of [
    child.replace('return','change(rest);return'),child.replace('{...rest}', '{...more} {...rest}'),
    child+'; Box.defaultProps={}',child.replace('className=', 'className="x" className=')
  ]) assert.deepEqual(read(fixture(host,code)),[])
})

function setup() {
  const source = fixture(), closure = extract(source), styles = [], modules = source.modules
  const revision = 'v1', platform = 'mobile', root = 'div', sheet = '#sheet'
  const data = {modules,styles,revision,platform}
  function mapping(files) {
    return {version:3,sources:files.map(k=>'repo:'+k),sourcesContent:files.map(k=>source.files[k])}
  }
  const map = mapping(['box.module.css']), scriptMap = mapping(['host.tsx','box.tsx'])
  const inputs = Object.fromEntries([...map.sources,...scriptMap.sources].map(file=>[file,{}]))
  const declarations = closure.places.filter(p=>p.kind==='css')
  const runtime = runtimeScope(closure,{inputs,maps:[map,scriptMap]})
  const scopePin = hash(data), pins = {source:hash(source),css:hash(css),map:hash(map)}
  const scopes = ['wide','narrow'].map((sample,i)=>{
    const rows = declarations.slice(0,2).map(({occurrence})=>({occurrence,ordinal:0}))
    const frame = {kind:'matched-rules',status:'diagnostic',revision,platform,root,sheet,
      sample,renderer:{viewport:sample},declarations,runtime,pins,rows,elements:[{}],external:[],
      gaps:[...closure.gaps,{reason:'browser rejected declaration',occurrence:declarations[2].occurrence,ordinal:0}]}
    const facts = [{slots:[{file:'box.module.css',wins:true,winnerOccurrence:rows[0].occurrence}]},
      i ? null : {slots:[{file:'kit.css',wins:false}]}]
    return {frame,facts,scopePin,observation:hash({frame,facts,scopePin})}
  })
  const samples = scopes.map(({frame:{sample,renderer},observation})=>({sample,renderer,observation}))
  return {source,closure,scopes,samples,build:{inputs,scriptMap},css,map,...data,root,sheet}
}

test('project replay retains all source spans and every view including losses and non-matches',()=>{
  const request = setup()
  const replay = replayProject(request)
  assert.equal(replay.status,'diagnostic')
  assert.deepEqual(replay.views.map(v=>v.declarations.map(d=>d.applications[0]?.status??d.status)),[
    ['wins','shadowed','rejected','unmatched'],['wins','unknown','rejected','unmatched']
  ])
  assert.deepEqual(replayProject(request),replay)
  for (const change of [
    a=>a.scopes.pop(),a=>a.scopes.reverse(),a=>a.samples.push(a.samples[0]),
    a=>a.closure.places.pop(),a=>a.source.files['box.tsx']+=' ',
    a=>a.scopes[0].facts[0].slots[0].wins=false,a=>a.css+=' ',a=>a.styles.push({}),
    a=>a.scopes[0].frame.rows.pop(),a=>a.build.scriptMap.sourcesContent[0]+=' '
  ]) {
    const copy = structuredClone(request)
    change(copy)
    assert.throws(()=>replayProject(copy))
  }
})

test('Apply analysis keeps failures in one job without authorizing a draft',()=>{
  const folder = mkdtempSync(join(tmpdir(),'oe-project-analysis-'))
  const project = setup(), catalog = {}
  const pins = {catalog:hash(catalog), project:hash(project)}
  const run = ()=>analyzeProject(folder,{project,catalog},pins)
  const report = run()
  assert.equal(report.status,'diagnostic')
  assert.deepEqual(report.plan.map(p=>p.uses.length),[2,2,2,0])
  assert.deepEqual(report.plan[2].reasons,['browser rejection'])
  assert.deepEqual(report.plan[3].reasons,['unobserved'])
  assert.ok(report.plan[0].reasons.includes('catalog-owner'))
  assert.ok(report.improvement.some(g=>g.cause==='missing-evidence'))
  assert.ok(report.improvement.some(g=>g.cause==='unsupported'))
  assert.deepEqual(run(),report)
  assert.throws(()=>analyzeProject(folder,{project,catalog:{new:true}},pins),/stale/)
  project.scopes.reverse()
  assert.throws(run,/stale/)
})

test('the controller checkpoints project analysis without accepting an unpinned mount or bypassing approval',async()=>{
  const {workflow}=await import('../atelier-engine/lib/openeasel-workflow.mjs')
  const project = setup(), catalog = {}, catalogPin=hash(catalog)
  const job = {run:'project',name:'preview',deferrals:[],
    analysis:{project,catalog,catalogPin,platform:project.platform,environment:project.samples}}
  const trust={project:{catalog:catalogPin,project:hash(project)}}
  const folder=()=>mkdtempSync(join(tmpdir(),'oe-project-controller-'))
  const dir=folder()
  const state=await workflow(dir,{job},trust)
  assert.equal(state.phase,'held')
  assert.equal(state.analyze.report.status,'diagnostic')
  assert.equal(state.analyze.report.plan.length,4)
  assert.deepEqual(state.analyze.report.elements.map(e=>e.tag),['div','Card'])
  assert.equal(state.generate,undefined)
  const same=await workflow(dir,{job,action:'status'},trust)
  assert.equal(hash(same.analyze),hash(state.analyze))
  const missing=await workflow(folder(),{job})
  assert.match(missing.reason.gaps[0],/controller pins/)
  project.samples.reverse()
  await assert.rejects(workflow(dir,{job,action:'status'},trust),/stale/)
})

test('runtime JSX includes both uses of a spread and excludes type-only trees',()=>{
  const app = 'import type {Unused} from "./types"; const events={onClick:go}; '+
    '<><button {...events} onClick={replace}/><button {...events}/></>'
  const source = {entry:'a.tsx',files:{'a.tsx':app,'types.tsx':'export type Unused=1; <main/>'}}
  const replay = {closure:extract(source),runtime:{files:[source.entry]}}
  const elements = projectElements(replay,source)
  assert.deepEqual(elements.map(e=>e.tag),['button','button'])
  const [losing,winning,other] = elements.flatMap(e=>e.attributes.flatMap(a=>a.actions))
  assert.equal(losing.winner,winning.occurrence)
  assert.notEqual(losing.occurrence,other.occurrence)
  assert.equal(other.winner,other.occurrence)
  const id = elements[1].attributes[0].occurrence
  replay.closure.inventory.occurrences = replay.closure.inventory.occurrences.filter(i=>i.id!==id)
  assert.throws(()=>projectElements(replay,source),/missing JSX occurrence/)
})

test('class signatures need consistent direct references to distinguish repeated uses',()=>{
  const file = 'a.tsx', css = 'a.module.css'
  const app = 'import m from "./a.module.css"; const view=<>'+
    '<button className={`${m.item} kit-button`} onClick={add}/>'+
    '{items.map(item=><button className={`${m.item} kit-button`} onClick={edit}/>)}'+
    '</>'
  const source = {entry:file,files:{[file]:app,[css]:'.item{display:block}'},modules:{[css]:{item:'row'}}}
  const replay = {closure:extract(source),runtime:{files:[file,css]},platform:'mobile'}
  const elements = projectElements(replay,source)
  const frame = {sample:'one',elements:[{tag:'button',classes:'row kit-button'}]}
  const row = (position,action)=>({sample:frame.sample,ordinal:0,siteFile:file,sites:[position],assignment:{action}})
  const first = row(app.indexOf('m.item'),'add'), last = row(app.lastIndexOf('m.item'),'edit')
  const check = (...results)=>inspectControls(replay,[{frame}],{},elements,[{results}])[0]
  assert.equal(check().sites.length,2)
  assert.equal(check().source.element,null)
  assert.equal(check(first).source.element,elements[0].id)
  assert.equal(check(last).source.element,elements[1].id)
  assert.equal(check(last).source.actions[0].occurrence,elements[1].attributes[1].occurrence)
  for (const conflict of [check(last,first),check({...first,siteFile:'b.tsx'}),check(last,{...last,assignment:{action:'add'}})]) {
    assert.equal(conflict.source.element,null)
    assert.equal(conflict.source.conflict,true)
    assert.ok(conflict.reasons.includes('whole component review'))
  }
})
