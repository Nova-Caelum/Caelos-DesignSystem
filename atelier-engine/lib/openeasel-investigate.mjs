import {join} from 'node:path'
import {guide} from './guide.mjs'
import {workflow} from './openeasel-workflow.mjs'
import {observe} from './openeasel-observe.mjs'
import {outsideVault} from './openeasel-package.mjs'
import {hash,media,trace} from './openeasel-lint.mjs'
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

async function turn(folder,{job,part,pointer,question,choices,adapter='pydantic',caps,command},state) {
  const early=state.phase==='held' && state.reason.stage==='analyze'
  const report=early && state.analyze.report
  const gap=report?.preparation?.gaps.find(g=>g.occurrence===part)
  const row=report?.integration?.rows?.find(r=>r.occurrence===part && (gap || ['ambiguous','unmatched'].includes(r.status)))
  if (!['held','review'].includes(state.phase) || (!state.convert?.ir && !row)) throw Error('no reviewable conversion')
  const {catalog,bindings,platform,policy}=early ? job.analysis : job.input ?? state.analyze.report.preparation.input
  if (early && pointer!==undefined) throw Error('invalid investigation scope')
  const uses=early ? [row] : bindings.filter(b=>b.part===part && (pointer===undefined || b.pointer===pointer))
  if (!early && uses.length>1) throw Error('specify one binding pointer for this part')
  if (!uses.length || !Array.isArray(choices) || choices.length>8 ||
      !choices.every(c=>typeof c==='string' && /^\{[\w.-]+\}$/.test(c) &&
        trace(catalog,c).value!==undefined)) throw Error('invalid investigation scope')
  const ir=state.convert?.ir
  const facts={part,platform,uses,alternatives:choices.map(c=>trace(catalog,c)),status:state.phase,
    inventory:early ? report.closure.places.filter(r=>r.occurrence===part) : state.convert.evidence.filter(r=>r.node===part),
    measurements:early ? report.observations.rows.filter(r=>r.occurrence===part) :
      state.phase==='review' ? state.handoff.canvas.ownership.find(r=>r.pointer===uses[0].pointer)?.samples :
        state.measure?.rows?.filter(r=>r.part===part && r.property===uses[0].property &&
          r.file==='source.css' && r.selectors?.includes(uses[0].selector) && media(r)===media(uses[0])),
    gaps:early ? gap ?? row.reason : state.reason}
  const revision=hash([state.identity,state.events,facts])
  const request={catalog,bindings,platform,policy,ir}
  // A held source has no conversion to validate or preview. Grant only
  // the base inspect, ask, propose and block operations.
  const checks=early ? {} : {
    validate:()=>audit({...request,type:'recipe',artifact:ir})
  }
  if (state.phase==='review') checks.regenerate=()=>{
    const result=generate(request)
    return {status:hash(result)===hash(state.generate)?'clean':'failed',artifact:hash(result)}
  }
  if (state.phase==='review') {
    checks.render=timeout=>renderCheck(state.handoff,false,timeout,uses[0].pointer)
    checks.interact=timeout=>renderCheck(state.handoff,true,timeout,uses[0].pointer)
  }
  const task={run:job.run,revision,question,choices,evidence:[JSON.stringify(facts)],adapter,caps,
    scope:{part,operations:Object.keys(checks),evidence:hash(facts),impact:early ? [part] : uses.map(u=>u.pointer)}}
  const identity=digest(task)
  const dir=join(folder,'guide')
  // Recover only a committed first guide checkpoint from an interrupted start.
  const recovering=!state.guided && command.action==='status' && existsSync(dir)
  const start=command.action==='start' || recovering
  if (start ? state.guided : state.guided!==identity) throw Error('unbound or duplicate guide')
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw Error('unsafe guide directory')
  const result=await guide(dir,task,command,()=>{},checks)
  if (recovering && (result.seq!==1 || result.phase!=='inspect')) throw Error(result.reason || 'unexpected prior guide activity')
  // A checkpoint can commit just before a crash in local observation capture.
  // Reconcile trusted history even for a closed guide, without replaying tools.
  if (command.action!=='status' || result.restored) observe(folder,'guide',{job:task},result)
  return {identity,start,result:{...result,scope:task.scope}}
}
