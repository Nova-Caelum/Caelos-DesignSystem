import {generateKeyPairSync,sign} from 'node:crypto'
import {capture} from '../../atelier-engine/lib/openeasel-improve.mjs'
import {approvalScope} from '../../atelier-engine/lib/openeasel-signoff.mjs'
import {hash} from '../../atelier-engine/lib/openeasel-lint.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {copyFileSync,mkdirSync,mkdtempSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createRequire} from 'node:module'
import {responsive} from '../fixtures/openeasel-responsive.mjs'
import {workflow} from '../../atelier-engine/lib/openeasel-workflow.mjs'
import {investigate} from '../../atelier-engine/lib/openeasel-investigate.mjs'

const cache=join(dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json'))),'.cache')
mkdirSync(cache,{recursive:true})
const caps={requests:10,tools:10,retries:2,context:128000,tokens:650000,output:2048,wallMs:120000,cost:0}

for (const adapter of ['pi','pydantic']) for (const mode of ['explicit','source']) {
test(adapter+' '+mode+' binds an answer to one declaration even if two share a part',async()=>{
  const original=responsive()
  const {run,name,analysis,deferrals}=original
  const job=mode==='source'?{run,name,analysis,deferrals}:original
  const folder=mkdtempSync(join(cache,'width-guide-'))
  const state=await workflow(folder,{job})
  assert.equal(state.phase,'review')
  const [base,other]=state.handoff.canvas.ownership
  const plan={job,part:base.part,question:'Which role applies at the breakpoint?',choices:[base.role,other.role],adapter,caps}
  await assert.rejects(investigate(folder,{...plan,command:{action:'start'}}),/specify one binding/)
  await assert.rejects(investigate(folder,{...plan,pointer:'/styles/9/role',command:{action:'start'}}),/invalid investigation scope/)
  plan.pointer=other.pointer
  let s
  async function go(action,phase,extra={}){
    s=await investigate(folder,{...plan,command:{action,seq:s?.seq,...extra}})
    assert.equal(s.phase,phase,JSON.stringify([s.reason,s.events?.at(-1)]))
    assert.deepEqual(s.scope.impact,[other.pointer])
  }
  await go('start','inspect')
  await assert.rejects(investigate(folder,{...plan,pointer:base.pointer,command:{action:'status'}}),/unbound or duplicate/)
  const turn=(op,phase,args={})=>go('turn',phase,{reply:{op,reason:'test',...args}})
  await turn('inspect','review')
  await turn('render','review')
  const report=s.events.at(-1).result
  assert.equal(report.status,'clean',JSON.stringify(report))
  assert.equal(report.pointer,other.pointer)
  assert.equal(report.sample,'at600')
  assert.deepEqual(report.viewport,[600,350])
  assert.equal(report.computed,'rgb(101, 67, 33)')
  assert.deepEqual(report.payloads,[])
  const proposal={owner:other.role,kind:'mapping',confidence:0.6,evidence:s.scope.evidence}
  await turn('ask','waiting',proposal)
  await go('answer','answered',{id:s.decision.id,owner:other.role})
  await turn('propose','writing',proposal)
  await go('resume','complete')
  const signoff=verification=>workflow(folder,{job,seq:state.seq+1,action:'signoff'},{verification})
  await assert.rejects(signoff({}),/unreviewed guide/)
  await assert.rejects(signoff({guide:s.receipt.digest}),/missing verification/)
  assert.equal((await workflow(folder,{job,action:'status'})).phase,'review')
})
}

// Disposable trust exercises the real review boundary without a catalog write.
function review(folder,job,{handoff,seq},guide){
  const verification={candidate:hash(handoff),guide}
  for (const key of ['installed','visual','behavior','accessibility','compatibility','catalog'])
    verification[key]={status:'passed',evidence:hash(['test',key])}
  verification.catalog.scope=hash(handoff.palette.integration)
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const scope=hash(approvalScope(handoff,verification))
  const receipt={scope,signature:sign(null,Buffer.from(scope),privateKey).toString('base64')}
  return workflow(folder,{job,action:'signoff',seq:seq+1,receipt},{verification,publicKey})
}

for (const fault of ['unresolved','retry','mismatch']) {
test('signed review after a render fault: '+fault,async t=>{
  const folder=mkdtempSync(join(cache,'review-guide-'))
  const job=responsive()
  const state=await workflow(folder,{job})
  const [base,other]=state.handoff.canvas.ownership
  const plan={job,part:base.part,pointer:base.pointer,question:'Role?',choices:[base.role,other.role],
    adapter:fault==='retry'?'pydantic':'pi',caps}
  let s
  async function go(action,phase,extra={}){
    s=await investigate(folder,{...plan,command:{action,seq:s?.seq,...extra}})
    assert.equal(s.phase,phase,s.reason)
  }
  const turn=(op,phase='review',args={})=>go('turn',phase,{reply:{op,reason:'test',...args}})
  await go('start','inspect')
  await turn('inspect')
  const {chromium}=createRequire(import.meta.url)('playwright')
  const launch=chromium.launch.bind(chromium)
  t.mock.method(chromium,'launch',async options=>{
    if (fault!=='mismatch') throw Error('browser unavailable')
    const browser=await launch(options)
    const open=browser.newPage.bind(browser)
    t.mock.method(browser,'newPage',async settings=>{
      const page=await open(settings)
      const style=page.addStyleTag.bind(page)
      t.mock.method(page,'addStyleTag',input=>style({content:input.content+'\n*{color:transparent!important}'}))
      return page
    })
    return browser
  })
  try {await turn('render')} finally {t.mock.restoreAll()}
  assert.equal(s.events.at(-1).result.status,fault==='mismatch'?'failed':'incomplete')
  function captured(){
    const groups=capture(folder,[]).filter(g=>g.observations.failure)
    assert.equal(groups.length,1)
    assert.equal(groups[0].observations.failure,1)
    assert.equal(groups[0].owner,fault==='mismatch'?'verifier':'tool')
    assert.doesNotMatch(JSON.stringify(groups),/browser unavailable|computed|request|pointer/)
  }
  captured()
  await turn(fault==='unresolved'?'regenerate':'render')
  assert.equal(s.events.at(-1).result.status,'clean')
  const proposal={owner:base.role,kind:'role',confidence:0.9,evidence:s.scope.evidence}
  await turn('ask','waiting',proposal)
  await go('answer','answered',{id:s.decision.id,owner:base.role})
  await turn('propose','writing',proposal)
  await go('resume','complete')
  captured()
  const attempt=review(folder,job,state,s.receipt.digest)
  if (fault==='retry') assert.equal((await attempt).phase,'signed')
  else {
    await assert.rejects(attempt,fault==='mismatch'?/failed guide check: render/:/incomplete guide check: render/)
    assert.equal((await workflow(folder,{job,action:'status'})).phase,'review')
  }
})
}

test('status reconciles a missed observation from a closed guide exactly once',async t=>{
  const folder=mkdtempSync(join(cache,'recover-observation-'))
  const job=responsive()
  const state=await workflow(folder,{job})
  const [base,other]=state.handoff.canvas.ownership
  const plan={job,part:base.part,pointer:base.pointer,question:'Role?',choices:[base.role,other.role],
    adapter:'pi',caps:{...caps,requests:2}}
  const run=command=>investigate(folder,{...plan,command})
  const start=await run({action:'start'})
  const inspect=await run({action:'turn',seq:start.seq,reply:{op:'inspect',reason:'test'}})
  const db=join(folder,'improvement','private.sqlite')
  const before=join(folder,'before.sqlite')
  copyFileSync(db,before)
  const {chromium}=createRequire(import.meta.url)('playwright')
  const launch=t.mock.method(chromium,'launch',async()=>{throw Error('unavailable')})
  const render=await run({action:'turn',seq:inspect.seq,reply:{op:'render',reason:'test'}})
  assert.equal(render.events.at(-1).result.status,'incomplete')
  const closed=await run({action:'turn',seq:render.seq,reply:{op:'render',reason:'test'}})
  assert.equal(closed.phase,'exhausted')
  // Recreate a restored checkpoint with an older local observation index.
  const groups=()=>capture(folder,[]).sort((a,b)=>a.owner.localeCompare(b.owner))
  const expected=groups()
  assert.deepEqual(expected.map(g=>g.owner).sort(),['guide-instructions','tool'])
  copyFileSync(before,db)
  assert.deepEqual(capture(folder,[]),[])
  for (let i=0;i<2;i++) {
    const restored=await run({action:'status'})
    assert.equal(restored.seq,closed.seq)
    assert.equal(restored.phase,'exhausted')
    assert.equal(restored.remaining.requests,0)
    assert.deepEqual(groups(),expected)
    assert.equal(launch.mock.callCount(),1)
  }
})
