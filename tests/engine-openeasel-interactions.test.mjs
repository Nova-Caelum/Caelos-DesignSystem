import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {generate} from '../atelier-engine/lib/openeasel-generate.mjs'
import {lint} from '../atelier-engine/lib/openeasel-lint.mjs'
import {scoped} from './fixtures/openeasel-scoped.mjs'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs'
import {convert} from '../atelier-engine/lib/openeasel-convert.mjs'
import {survey} from '../atelier-engine/lib/openeasel-survey.mjs'
import {match} from '../atelier-engine/lib/openeasel-match.mjs'
import {interactions,expectedInput} from './fixtures/openeasel-interactions.mjs'
import {workflow} from '../atelier-engine/lib/openeasel-workflow.mjs'

const cache=join(dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json'))),'.cache')
mkdirSync(cache,{recursive:true})
const root=()=>mkdtempSync(join(cache,'interaction-'))

test('source interaction roles survive conversion, measurement and generation',async()=>{
  const job=interactions()
  const result=await workflow(root(),{job})
  assert.equal(result.phase,'review',JSON.stringify(result.reason))
  const rows=result.analyze.report.integration.rows
  assert.deepEqual(rows.map(r=>r.owner),['title','hover','focus','pressed','disabled'].map(s=>'paint.desktop.'+s))
  assert.deepEqual(rows.map(r=>r.frames.map(f=>f.status)),[
    ['winner','loser','loser','loser','loser'],
    ['inactive','winner','inactive','loser','inactive'],
    ['inactive','inactive','winner','inactive','inactive'],
    ['inactive','inactive','inactive','winner','inactive'],
    ['inactive','inactive','inactive','inactive','winner']
  ])
  assert.equal(result.handoff.engine.approval,'pending')
})

test('an equal paint cannot hide a different owner, selector or state',()=>{
  assert.equal(convert(expectedInput()).status,'clean')
  for (const change of [
    input=>{
      const swap=s=>s.replace(/title|hover/g,m=>m==='title'?'hover':'title')
      input.css=input.css.replace(/--paint-desktop-\w+/g,swap)
      for (const b of input.bindings) b.purpose=swap(b.purpose)
    },
    ({catalog,bindings})=>{
      catalog.paint.desktop.hover.$extensions['app.caelos'].variant=['.other']
      bindings[1].variant=['.other']
    },
    ({catalog,bindings})=>{
      delete bindings[1].purpose
      Object.assign(bindings[1],{component:'controls.button',layout:'small',variant:'neutral',field:'ink'})
      catalog.controls={
        $extensions:{'app.caelos':{sharedConstruction:{paints:{over:{ink:'{paint.desktop.hover}'}}}}},
        button:{$extensions:{'app.caelos':{small:{platform:'desktop',variant:'neutral'},
          statePaints:{neutral:{hover:'over'}}}}}
      }
      Object.assign(catalog.paint.desktop.hover.$extensions['app.caelos'],{part:'.other',state:['disabled']})
    },
    input=>input.catalog.paint.desktop.hover.$extensions['app.caelos'].variant=[],
    input=>input.bindings[1].state='disabled',
    input=>input.css=input.css.replace(':hover',':hover:active'),
    input=>input.bindings.reverse()
  ]) {
    const input=expectedInput()
    change(input)
    input.policy.catalogPin=hash(input.catalog)
    assert.notEqual(convert(input).status,'clean',change.toString())
  }
})

test('no evidence for a state cannot count as a loss',async()=>{
  const {catalog,catalogPin,additions,...source}=interactions().analysis
  const {platform}=source
  const {draft}=await survey(source)
  for (const change of [
    p=>delete p.selectors, p=>p.sourceState=[':active'],p=>p.state=['disabled'],p=>p.part='.other',
    p=>{
      p.frames=p.frames.map(({sample})=>({sample,status:'inactive',part:null,winner:null,visible:null,computed:null}))
      p.coverage='overridden'
    }
  ]) {
    const copy=structuredClone(draft)
    change(copy.places[1])
    assert.throws(()=>match({draft:copy,draftPin:hash(copy),catalog,catalogPin,platform}),/invalid survey/)
  }
  draft.samples[1].action=null
  assert.throws(()=>match({draft,draftPin:hash(draft),catalog,catalogPin,platform}),/invalid survey/)
  source.environment.samples.splice(1,1)
  const result=await workflow(root(),{job:{...interactions(),analysis:{...source,catalog,catalogPin}}})
  assert.notEqual(result.phase,'review')
  assert.equal(result.handoff,undefined)
})

test('the observed renderer follows the explicit dark high-density request',async()=>{
  const {catalog,catalogPin,additions,...source}=interactions().analysis
  source.environment.renderer={colorScheme:'dark',deviceScaleFactor:2,reducedMotion:'reduce'}
  source.source.files['view.css']+='@media (prefers-color-scheme: dark) and (min-resolution: 2dppx){.title{color:#223344}}'
  const result=await survey(source)
  assert.equal(result.status,'draft',JSON.stringify(result.gaps))
  assert.deepEqual(result.draft.renderer,source.environment.renderer)
  assert.equal(result.draft.places.at(-1).frames[0].computed,'rgb(34, 51, 68)')
  for (const patch of [{deviceScaleFactor:8},{colorScheme:'other'},{offline:false},{reducedMotion:'no-preference'}]) {
    const copy=structuredClone(source)
    Object.assign(copy.environment.renderer,patch)
    assert.equal((await survey(copy)).status,'incomplete')
  }
})

test('lint independently checks the observed and emitted selector states',()=>{
  const input=expectedInput()
  const {ir}=convert(input)
  const {files,bindings}=generate({...input,ir})
  const swap=s=>s.replace(/:hover|:focus-visible/g,x=>x===':hover'?':focus-visible':':hover')
  const artifact=swap(files['components.css'])
  for (const b of bindings) b.selector=swap(b.selector)
  const result=lint({...input,bindings,type:'emitted-css',artifact})
  assert.equal(result.findings.filter(f=>f.rule==='selector-state').length,2)
  const direct=scoped()
  direct.bindings[0].selector='.title:hover'
  assert.equal(lint({...direct,platform:'desktop',type:'source-css',
    artifact:direct.css.replace('.title','.title:hover')}).status,'failed')
})
