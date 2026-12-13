import { idle } from './fixtures/openeasel-views.mjs';
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {generateKeyPairSync,sign} from 'node:crypto'
import {scoped} from './fixtures/openeasel-scoped.mjs'
import {hash} from '../atelier-engine/lib/openeasel-lint.mjs'
import {generate} from '../atelier-engine/lib/openeasel-generate.mjs'
import {workflow} from '../atelier-engine/lib/openeasel-workflow.mjs'
import {approvalScope} from '../atelier-engine/lib/openeasel-signoff.mjs'

const modules = dirname(dirname(createRequire(import.meta.url).resolve('typescript/package.json')))
function sample() {
  const base=join(modules,'.cache')
  mkdirSync(base,{recursive:true})
  const folder=mkdtempSync(join(base,'workflow-'))
  const input=scoped()
  input.platform='desktop'
  input.policy={catalogPin:hash(input.catalog)}
  const environment={browser:'159.0.8154.6',fonts:'browser-default',samples:[
    {id:'idle',...idle,host:{id:'a',label:'Alpha',disabled:false,name:'Letters'}}
  ]}
  const job={input,run:'test',environment,additions:[],deferrals:[],name:'Choices'}
  const send=(action,seq,more={})=>workflow(folder,{job,action,seq,...more})
  function cli(args,body,code=0) {
    const run=spawnSync(process.execPath,['atelier-engine/cli.mjs',...args],
      {input:JSON.stringify(body),encoding:'utf8'})
    assert.equal(run.status,code,run.stderr+run.stdout.slice(0,300))
    return JSON.parse(run.stdout)
  }
  return {folder,job,cli,send}
}

test('a deferral can cover zero places and still blocks approval after restart',async()=>{
  const {folder,job,send}=sample()
  const issue={scope:'optional host',reason:'no affected places',occurrences:[]}
  for (const bad of [null,{scope:' '},{reason:[]},{occurrences:null},{occurrences:[' ']},
      {occurrences:['foo','foo']},{occurrences:[' x']}]) {
    job.deferrals=[bad && {...issue,...bad}]
    await assert.rejects(send('start'),/review scope/)
  }
  job.deferrals=[issue]
  const state=await send('start')
  assert.equal(state.phase,'held')
  assert.equal(state.reason.stage,'handoff')
  assert.deepEqual(state.reason.gaps,[issue])
  assert.deepEqual(state.handoff.canvas.deferrals,[issue])
  assert.throws(()=>approvalScope(state.handoff,{}),/unresolved/)
  const saved=await send('status')
  assert.deepEqual(saved.reason,state.reason)
  await assert.rejects(send('signoff',saved.seq),/no candidate/)
  const {capture}=await import('../atelier-engine/lib/openeasel-improve.mjs')
  const clusters=capture(folder,[])
  assert.deepEqual(clusters.map(c=>c.observations),[{deferral:1}])
  assert.ok(!JSON.stringify(clusters).includes(issue.reason))
})

test('workflow resumes the exact CLI checkpoint, audits delivery and binds review to all evidence',async()=>{
  const {folder,job,send,cli}=sample()
  const args=['workflow','--job',folder]
  const start=cli(args,{job,until:'lint'})
  assert.equal(start.seq,3)
  assert.equal(start.phase,'running')
  const ir=structuredClone(start.convert.ir)
  ir.recipe.root.tag='div'
  assert.equal(generate({...job.input,ir}).status,'failed')
  delete ir.gate.structure
  assert.equal(generate({...job.input,ir}).status,'failed')
  await assert.rejects(send('start'),/existing job/)
  await assert.rejects(send('resume',2),/stale checkpoint/)
  await assert.rejects(send('resume',3,{job:{...job,run:'other'}}),/stale inputs/)
  const state=cli(args,{job,seq:3,action:'resume'})
  assert.equal(state.phase,'review',JSON.stringify(state.reason))
  assert.equal(state.restored,true)
  assert.deepEqual(start.events,state.events.slice(0,2))
  const {handoff,seq}=state
  const [owner]=handoff.canvas.ownership
  assert.equal(owner.samples[0].computed,'rgb(18, 52, 86)')
  assert.equal(owner.source.length,1)
  const {request,output}=handoff.palette
  const audit=cli(['lint'],{...request,type:'delivery',artifact:output,platform:'desktop'})
  assert.deepEqual(audit,state.audit)
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const verification={candidate:hash(handoff)}
  for (const k of ['installed','visual','behavior','accessibility','compatibility'])
    verification[k]={status:'passed',evidence:hash(['simulated',k])}
  assert.throws(()=>approvalScope(handoff,verification),/missing verification/)
  verification.catalog={scope:hash(job.input.catalog),evidence:hash('simulated baseline'),status:'passed'}
  const scope=hash(approvalScope(handoff,verification))
  const receipt={scope,signature:sign(null,Buffer.from(scope),privateKey).toString('base64')}
  const approve=trust=>workflow(folder,{job,action:'signoff',seq,receipt},trust)
  await assert.rejects(approve({verification}),/invalid or stale/)
  await assert.rejects(approve({verification:{...verification,guide:hash('other')},publicKey}),/unexpected guide/)
  await assert.rejects(approve({verification:{...verification,visual:{status:'passed',evidence:[hash('x')]}},publicKey}),/missing verification/)
  await assert.rejects(approve({verification:{...verification,visual:null},publicKey}),/missing verification/)
  const changed=structuredClone(handoff)
  changed.palette.additions.push({unexpected:true})
  assert.throws(()=>approvalScope(changed,verification),/unresolved candidate/)
  assert.equal((await approve({verification,publicKey})).phase,'signed')
  await assert.rejects(approve({verification,publicKey}),/stale checkpoint/)
})

test('cancel freezes a checkpoint and incomplete input never reaches emission',async()=>{
  const unreviewed=sample()
  unreviewed.job.additions=[null]
  const unresolved=await unreviewed.send('start')
  assert.equal(unresolved.phase,'held')
  assert.equal(unresolved.reason.stage,'analyze')
  assert.equal(unresolved.generate,undefined)
  assert.match(unresolved.reason.gaps[0],/unverified additions/)
  const {send}=sample()
  const {seq}=await send('start',undefined,{until:'convert'})
  const state=await send('cancel',seq)
  await assert.rejects(send('resume',state.seq),/cancelled/)
  const {send:hold,job}=sample()
  job.input.source=job.input.source.replace('onSelect(item.id)','onSelect(item.label)')
  const stopped=await hold('start')
  assert.equal(stopped.phase,'held')
  assert.equal(stopped.reason.stage,'convert')
  assert.equal(stopped.generate,undefined)
  assert.deepEqual((await hold('status')).reason,stopped.reason)
})
