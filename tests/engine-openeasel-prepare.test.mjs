import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {spawnSync} from 'node:child_process'
import {responsive} from './fixtures/openeasel-responsive.mjs'
import {practice} from './fixtures/openeasel-analysis.mjs'
import {workflow} from '../atelier-engine/lib/openeasel-workflow.mjs'
import {investigate} from '../atelier-engine/lib/openeasel-investigate.mjs'
import {convert} from '../atelier-engine/lib/openeasel-convert.mjs'
import {generate} from '../atelier-engine/lib/openeasel-generate.mjs'
import {hash} from '../atelier-engine/lib/openeasel-lint.mjs'

const cache=join(dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json'))),'.cache')
mkdirSync(cache,{recursive:true})
const root=()=>mkdtempSync(join(cache,'prepare-'))
const minimal=({run,name,analysis,deferrals})=>structuredClone({run,name,analysis,deferrals})

test('pinned raw module alone reaches the same draft as independently assigned bindings',async()=>{
  const original=responsive('max')
  const job=minimal(original)
  delete job.analysis.additions
  const before=hash(job)
  const dir=root()
  const cli=(command,body,exit=0)=>{
    const result=spawnSync(process.execPath,['atelier-engine/cli.mjs',command,...(command==='workflow'?['--job',dir]:[])],
      {encoding:'utf8',input:JSON.stringify(body)})
    assert.equal(result.status,exit,result.stderr+result.stdout.slice(0,200))
    return JSON.parse(result.stdout)
  }
  const standalone=cli('analyze',job.analysis,2)
  assert.equal(standalone.status,'review')
  const {input}=standalone.preparation
  assert.deepEqual(input,original.input)
  const draft=cli('convert',input)
  const expected=convert(original.input)
  assert.deepEqual(draft.ir,expected.ir)
  const paused=cli('workflow',{job,until:'analyze'})
  assert.equal(paused.phase,'running')
  assert.equal(paused.convert,undefined)
  assert.equal(paused.analyze.report.requestPin,hash(job.analysis))
  assert.deepEqual(paused.analyze.report,standalone)
  const altered=structuredClone(job)
  altered.analysis.source.files['view.css']+=' '
  await assert.rejects(workflow(dir,{job:altered,seq:paused.seq,action:'resume'}),/stale inputs/)
  const result=cli('workflow',{job,seq:paused.seq,action:'resume'})
  assert.equal(result.phase,'review',JSON.stringify(result.reason))
  assert.deepEqual(result.convert.ir,draft.ir)
  assert.deepEqual(result.generate,JSON.parse(JSON.stringify(generate({...original.input,ir:expected.ir}))))
  assert.deepEqual(result.handoff.canvas.ownership.map(r=>r.occurrence),standalone.integration.rows.map(r=>r.occurrence))
  assert.equal(result.handoff.engine.approval,'pending')
  assert.equal(result.handoff.palette.integration.baseline,result.handoff.palette.integration.snapshot)
  assert.equal(result.events.filter(e=>e.stage==='analyze').length,1)
  assert.equal(hash(job),before)
})

test('a proposed role, missing purpose, competing pointer, stale policy or absent winner holds a raw import',async()=>{
  const attempts=[
    [practice(),()=>{},/reviewed snapshot/],
    [responsive(),a=>delete a.catalog.purposes.alt,/independent catalog purpose/],
    [responsive(),a=>{
      const {purposes}=a.catalog
      purposes['group/title']=purposes.title
      delete purposes.title
    },/independent catalog purpose/],
    [responsive(),a=>{a.catalog.purposes.extra={same:a.catalog.purposes.title}},/independent catalog purpose/],
    [responsive(),a=>{a.policy={catalogPin:'stale'}},/inconsistent catalog pin/],
    [responsive(),a=>{a.environment.samples.shift()},/winning sample/]
  ]
  for(const [fixture,change,why] of attempts) {
    const job=minimal(fixture)
    const {analysis}=job
    change(analysis)
    analysis.catalogPin=hash(analysis.catalog)
    const dir=root()
    const state=await workflow(dir,{job})
    assert.equal(state.phase,'held')
    assert.equal(state.reason.stage,'analyze')
    assert.match(state.reason.gaps[0].reason,why)
    assert.equal(state.analyze.report.preparation?.input,undefined)
    assert.equal(state.convert,undefined)
    assert.equal(state.generate,undefined)
    if (state.reason.gaps[0].owner) {
      const {occurrence:part}=state.reason.gaps[0]
      const request={job,part,choices:['{paint.desktop.title}','{paint.desktop.alt}'],question:'Missing purpose?',
        caps:{requests:4,tools:4,retries:1,context:128000,tokens:650000,output:2048,wallMs:120000,cost:0},
        command:{action:'start'}}
      const other=state.analyze.report.integration.rows.find(r=>r.occurrence!==part)
      await assert.rejects(investigate(dir,{...request,part:other.occurrence}),/no reviewable/)
      const result=await investigate(dir,request)
      assert.equal(result.phase,'inspect')
      assert.deepEqual(result.scope.impact,[part])
      assert.deepEqual(result.scope.operations,[])
    }
  }
})

test('source-only jobs retain policy, nested purpose and review scope',async()=>{
  const job=minimal(responsive())
  const {analysis}=job
  const {purposes}=analysis.catalog
  purposes.group={title:purposes.title}
  delete purposes.title
  analysis.catalogPin=hash(analysis.catalog)
  analysis.policy={requiredParent:'Controls'}
  const state=await workflow(root(),{job})
  assert.equal(state.phase,'held')
  assert.equal(state.reason.stage,'convert')
  assert.equal(state.analyze.report.preparation.input.bindings[0].purpose,'/purposes/group/title')
  assert.ok(state.convert.irAudit.findings.some(f=>f.rule==='whole-recipe-required'))
  await assert.rejects(workflow(root(),{job:{...job,environment:analysis.environment}}),/source-only/)
  await assert.rejects(workflow(root(),{job:{...job,input:null}}),/missing job/)

  const dual=responsive()
  dual.analysis.policy={requiredParent:'Controls'}
  const conflict=await workflow(root(),{job:dual})
  assert.equal(conflict.phase,'held')
  assert.equal(conflict.reason.stage,'integrate')
  assert.equal(conflict.generate,undefined)
  const fresh=practice()
  fresh.analysis.policy={catalogPin:fresh.analysis.catalogPin}
  assert.equal((await workflow(root(),{job:fresh})).phase,'review')
})
