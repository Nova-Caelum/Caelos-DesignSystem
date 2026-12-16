import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {generateKeyPairSync,sign} from 'node:crypto'
import {practice} from './fixtures/openeasel-analysis.mjs'
import {analyze,reconcileSource} from '../atelier-engine/lib/openeasel-analyze.mjs'
import {workflow} from '../atelier-engine/lib/openeasel-workflow.mjs'
import {bindAnalysis} from '../atelier-engine/lib/openeasel-delta.mjs'
import {hash} from '../atelier-engine/lib/openeasel-lint.mjs'
import {approvalScope} from '../atelier-engine/lib/openeasel-signoff.mjs'

// Convert reads the platform from the job: a mobile job converts a mobile recipe, and
// the desktop-only catalog then has no value that serves it.
test('a mobile job converts a mobile recipe and finds no desktop value to integrate',async()=>{
  const {analysis}=practice()
  const report=await analyze({...analysis,platform:'mobile'})
  assert.equal(report.status,'failed')
  assert.equal(report.recipe.platform,'mobile')
  assert.deepEqual(report.gaps,[{reason:'no compatible sibling for paint.desktop.title'}])
})

test('analyze replays the module and its CSS before matching, never trusting a supplied DOM',async()=>{
  const {analysis}=practice()
  const request=JSON.stringify(analysis)
  const run=spawnSync(process.execPath,['atelier-engine/cli.mjs','analyze'],{input:request,encoding:'utf8'})
  assert.equal(run.status,2,run.stderr)
  const result=JSON.parse(run.stdout)
  assert.equal(result.status,'review',JSON.stringify(result.gaps))
  assert.equal(result.recipe.platform,'desktop')
  assert.equal(result.match.rows[0].status,'unmatched')
  assert.equal(result.integration.rows[0].status,'proposed')
  assert.equal(result.integration.additions[0].token.$extensions['app.caelos'].status,'draft')
  assert.equal(result.draftCss,practice().input.css)
  assert.deepEqual(result.integration.rows[0].dependencies,['paint.desktop.title','sys.desktop.ink'])
  assert.equal(result.context.filter(r=>r.responsibility==='host').length,4)
  assert.equal(result.observations.rows[0].computed,'rgb(18, 52, 86)')
  for (const mutate of [
    c=>c.places.pop(),c=>c.places.push({...c.places[0],occurrence:'extra'}),
    c=>c.places.at(-1).value='#ffffff',c=>c.inventory.imports[0].target='other.css',
    c=>c.inventory.occurrences.pop(),c=>c.inventory.files.reverse()
  ]) {
    const closure=structuredClone(result.closure)
    mutate(closure)
    assert.throws(()=>reconcileSource(analysis.source,'view.css',analysis.region,closure))
  }
  for (const mutate of [
    a=>a.source.files['other.css']='',a=>a.catalogPin='wrong',
    a=>a.source.files['view.jsx']+='; sideEffect()',
    a=>a.environment.samples[0].root={},a=>a.region.platform='mobile',a=>a.environment.browser='stale',
    a=>a.source.files['view.css']+='.orphan{color:#123456}'
  ]) {
    const a=JSON.parse(request)
    mutate(a)
    const report=await analyze(a)
    assert.equal(report.status,'incomplete')
    assert.ok(report.gaps.length)
    assert.equal(report.match,undefined)
  }
})

test('a raw source, draft sibling and supplied snapshot stay bound through resume and isolated signing',async()=>{
  const job=practice()
  const modules=dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json')))
  const base=join(modules,'.cache')
  mkdirSync(base,{recursive:true})
  const folder=mkdtempSync(join(base,'imported-'))
  const pin=hash(job)
  const omitted=structuredClone(job)
  delete omitted.analysis
  omitted.additions=[]
  const stale=structuredClone(job)
  stale.analysis.catalogPin='stale'
  for (const attempt of [omitted,stale]) {
    const held=await workflow(mkdtempSync(join(base,'held-')),{job:attempt})
    assert.equal(held.phase,'held')
    assert.equal(held.reason.stage,'analyze')
    assert.equal(held.generate,undefined)
    if (attempt===stale) assert.match(held.analyze.report.gaps[0].reason,/pin source/)
  }
  const checkpoint=await workflow(folder,{job,until:'audit'})
  const {phase,handoff,seq,measure,reason}=await workflow(folder,{job,action:'resume',seq:checkpoint.seq})
  assert.equal(phase,'review',JSON.stringify(reason))
  const {integration}=handoff.palette
  assert.equal(integration.baseline,job.analysis.catalogPin)
  assert.equal(integration.snapshot,job.input.policy.catalogPin)
  assert.equal(hash(job),pin)
  assert.equal(handoff.palette.output.distribution,'draft')
  assert.deepEqual(integration.report.observations.rows[0].box,
    measure.rows.find(r=>r.property==='color').box)
  for (const mutate of [
    j=>j.input.catalog.paint.desktop.other.$value='#123456',
    j=>j.input.catalog.paint.desktop.title.$extensions['app.caelos'].part='forged',
    j=>j.input.catalog.paint.desktop.title.$extensions['app.caelos'].status='draft',
    j=>j.input.catalog.purposes.extra='{paint.desktop.title}',
    j=>j.input.css+=' ',j=>j.input.bindings[0].part='n1',
    j=>j.input.source+=' ',j=>j.input.revision='moved',j=>j.additions[0].rationale='edited',
    (_,m)=>m.status='incomplete',(_,m)=>m.gaps.push('missing'),(_,m)=>m.browser='stale',
    (_,m)=>m.rows.find(r=>r.property==='color').winner='unrelated',
    (_,m)=>m.rows.find(r=>r.property==='color').resolved='wrong',
    (_,m)=>m.rows.find(r=>r.property==='color').computed='different'
  ]) {
    const [changed,observed]=structuredClone([job,measure])
    mutate(changed,observed)
    changed.input.policy.catalogPin=hash(changed.input.catalog)
    assert.throws(()=>bindAnalysis(changed,integration.report,observed))
  }
  const verification={candidate:hash(handoff)}
  for (const k of ['installed','visual','behavior','accessibility','compatibility'])
    verification[k]={status:'passed',evidence:hash(['simulated',k])}
  assert.throws(()=>approvalScope(handoff,verification),/missing verification/)
  const reused=practice()
  reused.analysis.catalog=structuredClone(reused.input.catalog)
  reused.analysis.catalogPin=hash(reused.analysis.catalog)
  reused.analysis.additions=reused.additions=[]
  const repeat=await workflow(mkdtempSync(join(base,'reuse-')),{job:reused})
  assert.equal(repeat.phase,'review',JSON.stringify(repeat.reason))
  assert.throws(()=>approvalScope(repeat.handoff,{...verification,candidate:hash(repeat.handoff)}),/missing verification/)
  verification.catalog={status:'passed',evidence:hash('simulated review'),scope:hash('other')}
  assert.throws(()=>approvalScope(handoff,verification),/missing verification/)
  verification.catalog.scope=hash(integration)
  const scope=hash(approvalScope(handoff,verification))
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const receipt={scope,signature:sign(null,Buffer.from(scope),privateKey).toString('base64')}
  const approved=await workflow(folder,{job,action:'signoff',seq,receipt},{publicKey,verification})
  assert.equal(approved.phase,'signed')
  assert.equal(approved.handoff.palette.output.distribution,'draft')
  assert.equal(hash(job),pin)
})

for (const kind of ['unmatched','ambiguous']) test('analysis hold retains '+kind+' evidence for a bounded investigation',async()=>{
  const {investigate}=await import('../atelier-engine/lib/openeasel-investigate.mjs')
  const {capture}=await import('../atelier-engine/lib/openeasel-improve.mjs')
  const modules=dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json')))
  const base=join(modules,'.cache')
  mkdirSync(base,{recursive:true})
  const folder=mkdtempSync(join(base,'early-'))
  const job=practice()
  const part=job.additions[0].occurrence
  job.additions=job.analysis.additions=[]
  if(kind==='ambiguous'){
    const {title}=job.input.catalog.paint.desktop
    Object.assign(job.analysis.catalog.paint.desktop,{title,duplicate:structuredClone(title)})
    job.analysis.catalogPin=hash(job.analysis.catalog)
  }
  const state=await workflow(folder,{job})
  assert.equal(state.phase,'held')
  assert.equal(state.reason.stage,'analyze')
  assert.equal(state.analyze.report.integration.rows[0].status,kind)
  const groups=capture(folder,[])
  for (const key of ['failure',kind==='ambiguous'?'ambiguous':'deferral'])
    assert.ok(groups.some(g=>g.observations[key]===1),JSON.stringify(groups))
  const request={job,part,choices:['{sys.desktop.ink}','{paint.desktop.other}'],question:'Missing role?',
    caps:{requests:4,tools:4,retries:1,context:128000,tokens:650000,output:2048,wallMs:120000,cost:0},
    command:{action:'start'}}
  await assert.rejects(investigate(folder,{...request,part:'other'}),/no reviewable/)
  const result=await investigate(folder,request)
  assert.equal(result.phase,'inspect')
  assert.deepEqual(result.scope.impact,[part])
  assert.deepEqual(result.scope.operations,[])
  const check=await investigate(folder,{...request,command:{action:'status'}})
  assert.deepEqual(check.scope,result.scope)
  assert.equal((await workflow(folder,{job,action:'status'})).phase,'held')
})
