import { standard } from '../fixtures/openeasel-views.mjs';
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,copyFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createRequire} from 'node:module'
import {interactions} from '../fixtures/openeasel-interactions.mjs'
import {scoped} from '../fixtures/openeasel-scoped.mjs'
import {hash} from '../../atelier-engine/lib/openeasel-lint.mjs'
import {workflow} from '../../atelier-engine/lib/openeasel-workflow.mjs'
import {investigate} from '../../atelier-engine/lib/openeasel-investigate.mjs'
import {renderCheck} from '../../atelier-engine/lib/openeasel-render-check.mjs'

const cache=join(dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json'))),'.cache')
mkdirSync(cache,{recursive:true})
const caps={requests:10,tools:10,retries:2,context:128000,tokens:650000,output:2048,wallMs:120000,cost:0}
for (const adapter of ['pi','pydantic']) test(adapter+' scopes checks to the workflow and never signs a recommendation',async()=>{
  const folder=mkdtempSync(join(cache,'investigate-'))
  const input=scoped()
  input.platform='desktop'
  input.policy={catalogPin:hash(input.catalog)}
  const job={input,run:'case',environment:{browser:'159.0.8154.6',fonts:'browser-default',samples:[
    {id:'a',...standard,host:{id:'a',name:'Choice',label:'One',disabled:false}}]},name:'Choice',additions:[],deferrals:[]}
  const state=await workflow(folder,{job})
  assert.equal(state.phase,'review')
  const choices=['{ink.shared.title}','{ink.shared.icon}']
  const plan={job,part:'n2',question:'Title role?',choices,adapter,caps}
  let s
  async function go(action,phase,extra={}){
    s=await investigate(folder,{...plan,command:{action,seq:s?.seq,...extra}})
    assert.equal(s.phase,phase,JSON.stringify([s.reason,s.events?.at(-1)]))
  }
  const turn=(op,phase='review',args={})=>go('turn',phase,{reply:{op,reason:'test',...args}})
  // Recreate a crash after the first native checkpoint, before the workflow binding.
  const previous=join(folder,'before.sqlite')
  const controller=join(folder,'workflow','guide.sqlite')
  copyFileSync(controller,previous)
  await go('start','inspect')
  copyFileSync(previous,controller)
  await assert.rejects(investigate(folder,{...plan,question:'Other?',command:{action:'status'}}),/job or runtime changed/)
  await go('status','inspect')
  assert.equal(s.restored,true)
  assert.equal(s.seq,1)
  await turn('inspect')
  await turn('publish')
  assert.equal(s.events.at(-1).kind,'rejected')
  for(const op of ['validate','regenerate','render','interact']) {
    await turn(op)
    assert.equal(s.events.at(-1).result.status,'clean',JSON.stringify(s.events.at(-1)))
  }
  assert.deepEqual(s.events.at(-1).result.payloads,['second'])
  const proposal={owner:choices[1],kind:'mapping',confidence:0.6,evidence:s.scope.evidence}
  await turn('ask','review',{...proposal,evidence:'other'})
  assert.equal(s.events.at(-1).kind,'rejected')
  await turn('ask','waiting',proposal)
  const signoff=verification=>workflow(folder,{job,seq:state.seq+1,action:'signoff'},{verification})
  await assert.rejects(signoff({}),/unresolved guide/)
  const {id}=s.decision
  await go('answer','answered',{id,owner:choices[0]})
  await turn('propose','writing',{...proposal,owner:choices[0]})
  await go('resume','complete')
  assert.ok(s.receipt.digest)
  await assert.rejects(signoff({}),/unreviewed guide/)
  await assert.rejects(signoff({guide:s.receipt.digest}),/missing verification/)
  assert.equal((await workflow(folder,{job,action:'status'})).phase,'review')
  state.handoff.palette.output.files['components.js']+=';throw Error("unexpected")'
  await assert.rejects(renderCheck(state.handoff,true,3000,s.scope.impact[0]),/changed generated files/)
})

test('guide replays the selected state on its pinned renderer and rejects a wrong observation',async()=>{
  const folder=mkdtempSync(join(cache,'observed-'))
  const {handoff}=await workflow(folder,{job:interactions()})
  const expected={default:'rgb(18, 52, 86)',hover:'rgb(18, 52, 86)',focus:'rgb(51, 153, 102)',
    pressed:'rgb(170, 187, 204)',disabled:'rgb(136, 136, 136)'}
  assert.deepEqual(handoff.canvas.ownership.map(row=>row.state),Object.keys(expected))
  for (const {pointer,state} of handoff.canvas.ownership) {
    const report=await renderCheck(handoff,state==='pressed',8000,pointer)
    assert.equal(report.status,'clean',JSON.stringify(report))
    assert.equal(report.computed,expected[state])
    assert.equal(report.pointer,pointer)
    assert.equal(report.sample,state==='default'?'at599':state)
    assert.deepEqual([report.viewport,report.dark,report.dpr,report.reduced],[[599,350],true,2,true])
    assert.deepEqual(report.payloads,state==='pressed'?['second']:[])
  }
  const [binding]=handoff.canvas.ownership
  await assert.rejects(renderCheck(handoff,false,8000,'/styles/9/role'),/missing observation/)
  const witness=binding.samples.find(row=>row.status==='winner')
  witness.computed=expected.disabled
  const bad=await renderCheck(handoff,false,8000,binding.pointer)
  assert.equal(bad.status,'failed')
  assert.equal(bad.expected,expected.disabled)
  assert.equal(bad.computed,expected.default)
  handoff.canvas.comparison.renderer.extra=true
  await assert.rejects(renderCheck(handoff,false,8000,binding.pointer),/missing observation/)
})
