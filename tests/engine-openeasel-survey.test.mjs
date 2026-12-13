import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {responsive} from './fixtures/openeasel-responsive.mjs'
import {survey} from '../atelier-engine/lib/openeasel-survey.mjs'
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs'
import {match} from '../atelier-engine/lib/openeasel-match.mjs'
import {integrate} from '../atelier-engine/lib/openeasel-integrate.mjs'

function cli(command,input) {
  const result=spawnSync(process.execPath,['atelier-engine/cli.mjs',command],
    {input:JSON.stringify(input),encoding:'utf8',timeout:120000})
  assert.equal(result.status,2,result.stderr)
  return JSON.parse(result.stdout)
}

test('source-only survey survives two process boundaries and matches the connected run',()=>{
  const {analysis}=responsive()
  const {catalog,catalogPin,additions,...source}=analysis
  const result=cli('survey',source)
  assert.equal(result.status,'draft',JSON.stringify(result.gaps))
  const {draft,draftPin}=result
  const {platform}=source
  assert.equal(draftPin,hash(draft))
  assert.equal(draft.requestPin,hash(source))
  assert.deepEqual(draft.files.map(f=>f.sha256).sort(),Object.values(source.source.files).map(hash).sort())
  assert.equal(draft.context.filter(c=>c.responsibility==='host').length,4)
  assert.equal(JSON.stringify(draft).includes('paint.desktop'),false)
  const [base,conditional]=draft.places
  assert.deepEqual(base.frames.map(f=>[f.sample,f.part,f.status,f.winner]),[
    ['at599','n2','winner',base.occurrence],
    ['at600','n2','loser',conditional.occurrence],
    ['at601','n2','loser',conditional.occurrence]
  ])
  assert.deepEqual(conditional.frames.map(f=>f.status),['inactive','winner','winner'])
  const exchange={draft,draftPin,catalog,catalogPin,platform}
  const matched=cli('match',exchange)
  assert.equal(matched.status,'review')
  assert.deepEqual(matched.rows.map(r=>r.frames),draft.places.map(p=>p.frames))
  const integrated=cli('integrate',{...exchange,match:matched})
  assert.equal(integrated.status,'review')
  assert.deepEqual(integrated.rows.map(r=>r.dependencies),[
    ['paint.desktop.title','sys.desktop.ink'],['paint.desktop.alt','sys.desktop.alt']])
  const report=cli('analyze',analysis)
  assert.deepEqual(report.match,matched)
  assert.deepEqual(report.integration,integrated)
  assert.equal(report.sourcePin,draft.requestPin)

  for (const change of [
    x=>delete x.draftPin,x=>delete x.catalogPin,x=>x.draft.files.reverse(),
    x=>x.draft.places.pop(),x=>x.draft.places.push(x.draft.places[0]),
    x=>x.draft.places[0].frames[0].part='other',x=>x.draft.places[0].frames.pop(),
    x=>x.draft.samples.reverse(),x=>x.platform='mobile',x=>x.draft.kind='legacy',
    x=>x.catalog.purposes={},x=>x.source=source
  ]) {
    const bad=structuredClone(exchange)
    change(bad)
    assert.throws(()=>match(bad),/invalid survey/)
  }
  for (const change of [
    d=>delete d.renderer, d=>delete d.requestPin,d=>delete d.files,d=>delete d.kind,
    d=>d.samples.push(d.samples[0]),d=>d.places[0].frames.push(d.places[0].frames[0]),
    d=>d.places[1].coverage='overridden', d=>d.places[0].frames[1].winner='unlinked',
    d=>d.places[0].frames[1].computed='blue',d=>d.places[0].frames[0].part='unknown',
    d=>d.places[0].frames[0]={...d.places[1].frames[0]},
    d=>d.places[0].frames.push({...d.places[1].frames[0]})
  ]) {
    const altered=structuredClone(draft)
    change(altered)
    const repinned={...exchange,draft:altered,draftPin:hash(altered)}
    assert.throws(()=>match(repinned),/invalid survey/)
    assert.equal(integrate({...repinned,match:matched}).status,'failed')
  }
  assert.equal(integrate({...exchange,source,match:matched}).status,'failed')
  const changed=structuredClone(matched)
  changed.rows[0].frames[0].part='other'
  assert.equal(integrate({...exchange,match:changed}).status,'failed')
  assert.equal(integrate({...exchange,draftPin:undefined,match:matched}).status,'failed')
})

test('rendered overrides and interaction winners keep disjoint sample identities',async()=>{
  const {catalog,catalogPin,additions,...source}=responsive().analysis
  const {environment}=source
  const sample=environment.samples[0]
  environment.samples=[sample,...['hover','focus','press'].map(type=>({
    ...sample,id:type,action:{part:'n2',type}
  }))]
  const base=source.source.files['view.css'].split('@')[0]
  source.source.files['view.css']=[base,base,...['hover','focus-visible','active']
    .map(state=>base.replace('.title','.title:'+state))].join('')
  const {draft,gaps}=await survey(source)
  assert.ok(draft,JSON.stringify(gaps))
  const [loser,rest,hover,focus,pressed]=draft.places
  assert.equal(loser.coverage,'overridden')
  assert.deepEqual(loser.frames.map(f=>f.winner),[rest,hover,focus,pressed].map(p=>p.occurrence))
  for (const [i,p] of [rest,hover,focus,pressed].entries()) {
    assert.equal(p.coverage,'visible-winner')
    assert.equal(p.frames[i].status,'winner')
    assert.equal(p.frames[i].part,'n2')
    assert.ok(p.frames[i].box.width>0)
    assert.equal(p.frames[i].computed,'rgb(18, 52, 86)')
  }
  for (const change of [
    x=>x.catalog=catalog,x=>x.policy={},x=>x.environment.samples[0].root=draft.recipe.root,
    x=>x.environment.samples[0].host.current='false',x=>x.environment.samples[0].host.owner='other',x=>x.region.answers=[],
    x=>x.source.files['view.css']=base+'.title{visibility:hidden}'
  ]) {
    const bad=structuredClone(source)
    change(bad)
    const held=await survey(bad)
    assert.equal(held.status,'incomplete')
    assert.equal(held.draft,undefined)
    assert.ok(held.gaps.length)
  }
})

test('button presence selectors see the same literal type and empty title as the source',async()=>{
  const {catalog,catalogPin,additions,...source}=responsive().analysis
  const files=source.source.files
  files['view.jsx']=files['view.jsx'].replace('type="button"','type="button" title={item.hint}')
  source.environment.samples[0].host={...source.environment.samples[0].host,hint:''}
  files['view.css']='.title{color:red}button:not([type]){color:blue}button[title]{color:green}'
  const impossible=await survey(source)
  assert.equal(impossible.status,'incomplete')
  assert.ok(impossible.gaps.some(g=>g.reason==='No matched part across samples'))
  files['view.css']=files['view.css'].replace('button:not([type]){color:blue}','')
  const {draft,gaps}=await survey(source)
  assert.ok(draft,JSON.stringify(gaps))
  const [base,present]=draft.places
  assert.equal(present.frames[0].status,'winner')
  assert.equal(base.frames[1].status,'winner')
})

test('static match accepts optional valid pins and rejects stale ones',()=>{
  const {catalog,catalogPin,source,platform}=responsive().analysis
  const draft=cli('extract',{entry:'view.css',files:{'view.css':source.files['view.css']}})
  const input={catalog,draft,platform}
  const result=match(input)
  assert.equal(result.status,'review')
  assert.deepEqual(match({...input,catalogPin}),result)
  assert.deepEqual(match({...input,catalogPin,draftPin:hash(draft)}),result)
  assert.throws(()=>match({...input,catalogPin:'wrong'}),/stale static/)
})
