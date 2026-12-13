import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync} from 'node:fs'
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
