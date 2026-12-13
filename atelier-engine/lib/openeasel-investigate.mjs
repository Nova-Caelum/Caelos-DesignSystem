import {join} from 'node:path'
import {guide} from './guide.mjs'
import {workflow} from './openeasel-workflow.mjs'
import {observe} from './openeasel-observe.mjs'
import {outsideVault} from './openeasel-package.mjs'
import {hash,trace} from './openeasel-lint.mjs'
import {audit} from './openeasel-audit.mjs'
import {generate} from './openeasel-generate.mjs'
import {renderCheck} from './openeasel-render-check.mjs'
import {digest} from './guide-store.mjs'
import {existsSync,lstatSync} from 'node:fs'

export async function investigate(root,request) {
  const folder=outsideVault(root)
  return workflow(folder,{job:request.job,action:'status'},{
    investigation: state=>turn(folder,request,state)
  })
}

async function turn(folder,{job,part,question,choices,adapter='pydantic',caps,command},state) {
  if (!['held','review'].includes(state.phase) || !state.convert?.ir) throw Error('no reviewable conversion')
  const {catalog,bindings,platform,policy}=job.input
  const uses=bindings.filter(b=>b.part===part)
  if (!uses.length || !Array.isArray(choices) || choices.length>8 ||
      !choices.every(c=>typeof c==='string' && /^\{[\w.-]+\}$/.test(c) &&
        trace(catalog,c).value!==undefined)) throw Error('invalid investigation scope')
  const ir=state.convert.ir
  const facts={part,platform,uses,inventory:state.convert.evidence.filter(r=>r.node===part),
    alternatives:choices.map(c=>trace(catalog,c)),measurements:state.measure?.rows?.filter(r=>r.part===part),
    status:state.phase,gaps:state.reason}
  const revision=hash([state.identity,state.events,facts])
  const request={catalog,bindings,platform,policy,ir}
  const checks={
    validate:()=>audit({...request,type:'recipe',artifact:ir})
  }
  if (state.phase==='review') checks.regenerate=()=>{
    const result=generate(request)
    return {status:hash(result)===hash(state.generate)?'clean':'failed',artifact:hash(result)}
  }
  if (state.phase==='review') {
    checks.render=timeout=>renderCheck(state.handoff,false,timeout)
    checks.interact=timeout=>renderCheck(state.handoff,true,timeout)
  }
  const task={run:job.run,revision,question,choices,evidence:[JSON.stringify(facts)],adapter,caps,
    scope:{part,operations:Object.keys(checks),evidence:hash(facts),impact:uses.map(u=>u.pointer)}}
  const identity=digest(task)
  const dir=join(folder,'guide')
  // Recover only a committed first guide checkpoint from an interrupted start.
  const recovering=!state.guided && command.action==='status' && existsSync(dir)
  const start=command.action==='start' || recovering
  if (start ? state.guided : state.guided!==identity) throw Error('unbound or duplicate guide')
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw Error('unsafe guide directory')
  const result=await guide(dir,task,command,()=>{},checks)
  if (recovering && (result.seq!==1 || result.phase!=='inspect')) throw Error(result.reason || 'unexpected prior guide activity')
  if(command.action!=='status') observe(folder,'guide',{job:task},result)
  return {identity,start,result:{...result,scope:task.scope}}
}
