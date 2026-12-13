import {test} from 'node:test'
import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {digest} from '../../atelier-engine/lib/guide-store.mjs'
import {match} from '../../atelier-engine/lib/openeasel-match.mjs'

const root=resolve('node_modules/.cache/paired')
const caps={requests:3,tools:3,retries:0,context:32768,tokens:65536,output:512,wallMs:120000,cost:0}
const leaf=()=>({$type:'color',$value:'#abc',$extensions:{'app.caelos':{
  tier:'foundation',platform:'shared',part:'marker',property:'color',state:[]}}})
const place={file:'sample',start:0,end:3,part:'marker',property:'color',value:'#abc',state:[],occurrence:'mark1'}
const sample={draft:{version:1,inventory:[],places:[place]},catalog:{grid:leaf(),panel:leaf()},platform:'desktop'}
const plan=[{id:'accept',answer:'grid'},{id:'correct',answer:'panel'}]
const arms=['scripts','pydantic','pi']
function call(folder,op,payload,exit=0){
  const child=spawnSync(process.execPath,['atelier-engine/cli.mjs',op,'--job',folder],{
    encoding:'utf8',input:JSON.stringify(payload),timeout:60000})
  assert.equal(child.status,exit,child.stderr+child.stdout)
  return JSON.parse(child.stdout)
}
function trial(root,adapter,item){
  const folder=mkdtempSync(join(root,adapter+'-'))
  const start=performance.now()
  const matched=call(folder,'match',sample,2)
  assert.deepEqual(matched,JSON.parse(JSON.stringify(match(sample))))
  const [row]=matched.rows
  assert.equal(row.status,'ambiguous')
  const choices=row.alternatives.map(a=>a.path)
  assert.deepEqual(choices,['grid','panel'])
  const observation={adapter,case:item.id,attempts:1,recovered:0,decisions:0,wrongOwners:0,missed:1,
    recommendationsWrong:0,successes:0,spend:0}
  if(adapter!=='scripts'){
    const job={run:item.id,adapter,revision:digest(matched),question:'Which role owns '+row.occurrence+'?',
      choices,evidence:[row.reason,...row.alternatives.map(a=>JSON.stringify(a))],caps}
    let state
    function step(action,fields={}){
      state=call(folder,'guide',{job,command:{action,seq:state?.seq,...fields}})
      return state
    }
    step('start')
    step('turn',{reply:{op:'inspect',reason:'Check candidate chains'}})
    const hold=step('turn',{reply:{op:'ask',reason:'Both chains qualify. Confirm the first alternative.',owner:choices[0]}})
    assert.equal(hold.phase,'waiting')
    const restored=step('status')
    assert.deepEqual(restored.decision,hold.decision)
    assert.equal(restored.remaining.requests,1)
    observation.recovered++
    observation.recommendationsWrong+=Number(restored.decision.recommendation!==item.answer)
    step('answer',{id:hold.decision.id,owner:item.answer})
    observation.decisions++
    const answer=state.events.find(e=>e.kind==='answer')
    step('turn',{reply:{op:'propose',reason:'Use the confirmed owner in the local draft',owner:answer.owner}})
    step('resume')
    assert.equal(state.phase,'complete')
    const db=new DatabaseSync(join(folder,'guide','draft.sqlite'),{readOnly:true})
    try{
      const rows=db.prepare('SELECT * FROM proposals').all()
      assert.equal(rows.length,1)
      const draft=JSON.parse(rows[0].body)
      assert.equal(digest(draft),state.receipt.digest)
      assert.equal(draft.status,'draft')
      observation.missed=0
      observation.wrongOwners=Number(draft.owner!==item.answer)
      observation.successes=Number(draft.owner===item.answer)
    }finally{db.close()}
  }
  const groups=call(folder,'improve',[])
  assert.ok(groups.some(g=>g.observations.ambiguous===1))
  if(adapter!=='scripts'){
    assert.ok(groups.some(g=>g.observations.deferral===1))
    assert.equal(groups.some(g=>g.observations.correction===1),item.id==='correct')
  }
  return {...observation,latencyMs:Math.round(performance.now()-start)}
}

test('paired ambiguous owner trials stop safely or produce one externally confirmed draft',()=>{
  mkdirSync(root,{recursive:true})
  const dir=mkdtempSync(join(root,'batch-'))
  const write=(key,value)=>writeFileSync(join(dir,key+'.json'),JSON.stringify(value,null,2),{flag:'wx'})
  write('plan',{sample,caps,plan,arms})
  console.log(dir)
  for (const arm of arms) {
    const runs=plan.map(item=>trial(dir,arm,item))
    const sum=key=>runs.reduce((n,o)=>n+o[key],0)
    const successes=sum('successes')
    const summary={arm,attempts:sum('attempts'),successes,wrongOwners:sum('wrongOwners'),
      recommendationsWrong:sum('recommendationsWrong'),recoveries:sum('recovered'),
      humanDecisionsSimulated:sum('decisions'),missedActions:sum('missed'),elapsedMs:sum('latencyMs'),
      spend:sum('spend'),costPerVerifiedSuccess:successes?sum('spend')/successes:null}
    write(arm,{runs,summary})
    console.log(JSON.stringify(summary))
    assert.equal(successes,arm==='scripts'?0:plan.length)
    assert.equal(summary.wrongOwners,0)
  }
})
