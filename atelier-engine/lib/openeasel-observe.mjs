import {readFileSync} from 'node:fs'
import {capture,sha} from './openeasel-improve.mjs'
import {outsideVault} from './openeasel-package.mjs'

const owners = {handoff:'tool', guide:'guide-instructions', analyze:'matching', match:'matching', integrate:'matching', convert:'extraction', inventory:'extraction',
  survey:'extraction', extract:'extraction', generate:'generator', lint:'verifier'}
const checks={validate:['audit','verifier'],regenerate:['generate','generator'],
  render:['render-check','verifier'],interact:['render-check','behavior']}
const revision=file=>sha(readFileSync(new URL('./'+file+'.mjs',import.meta.url)))
export function observe(folder, command, input, result) {
  const owner = owners[command]
  if (!owner) throw Error('unknown operation')
  const source = {extract:'closure',handoff:'workflow'}[command] ?? command
  const file = command==='guide' ? 'guide' : 'openeasel-'+source
  const version = revision(file)
  const events=[]
  const add=(kind,cause,evidence)=>events.push({owner,version,kind,cause,evidence})
  if (command==='guide') {
    const {phase,events:log=[],run,seq,reason,decision,remaining} = result
    const evidence={run,seq,phase,reason}
    // The log is cumulative. Stable request evidence deduplicates across resumes.
    for (const {kind,request,result:report} of log) {
      if (!Object.hasOwn(checks,kind) || report?.status==='clean') continue
      const [source,target]=checks[kind]
      const failed=report?.status==='failed'
      events.push({kind:'failure',owner:failed?target:'tool',version:revision('openeasel-'+source),
        cause:failed?'other':'missing-evidence',evidence:{run,request,kind,report}})
    }
    if (['held','blocked','exhausted'].includes(phase))
      add('failure',phase==='exhausted'?'budget':'interruption',evidence)
    if (phase==='waiting') add('deferral','missing-evidence',{...evidence,decision})
    const answer=log.find(e=>e.kind==='answer')
    if (answer && answer.owner!==decision?.recommendation) add('correction','identity',{run,answer,decision})
    const rejected=log.filter(e=>e.kind==='rejected')
    if (rejected.length) add('excess-retries','unsupported',{run,rejected})
    if (phase==='complete') {
      const {tokens}=input.job.caps
      if (tokens && remaining.tokens<=0.2*tokens) add('expensive-success','budget',{...evidence,tokens,left:remaining.tokens})
    }
  } else {
    if (command==='handoff' && result.canvas?.deferrals?.length) {
      for (const decision of result.canvas.deferrals) add('deferral','missing-evidence',{run:result.run,decision})
    } else if (['failed','incomplete','blocked'].includes(result.status))
      add('failure',result.findings?.some(f=>f.rule==='color-conflict')?'srgb-disagreement':'unsupported',{input,result})
    const report = result.report ?? result
    for (const row of report.integration?.rows ?? report.rows ?? report.match?.rows ?? []) {
      if (row.status==='ambiguous') add('ambiguous','identity',row)
      if (row.status==='unmatched') add('deferral','missing-evidence',row)
    }
  }
  return capture(outsideVault(folder),events)
}
