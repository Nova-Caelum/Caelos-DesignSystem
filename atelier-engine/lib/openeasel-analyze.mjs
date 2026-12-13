import {selectorState} from './openeasel-states.mjs'
import {survey} from './openeasel-survey.mjs'
export {reconcileSource} from './openeasel-survey.mjs'
import {match} from './openeasel-match.mjs'
import {integrate} from './openeasel-integrate.mjs'
import {rewrite} from './openeasel-delta.mjs'
import {hash,media} from './openeasel-lint.mjs'

// Never execute submitted script or accept a caller-supplied DOM as a proxy
// for its contents. A supported region supplies the observed nodes itself.
export async function analyze(request) {
  const out={version:1,status:'incomplete',requestPin:hash(request),gaps:[]}
  try {
    request=structuredClone(request)
    const {catalog,catalogPin,additions=[],policy={},...sourceRequest}=request
    const {files}=sourceRequest.source
    const [stylesheet]=sourceRequest.environment.order
    if (!catalog || catalogPin!==hash(catalog)) throw Error('pin source revision and catalog')
    if (!policy || typeof policy!=='object' || Array.isArray(policy) ||
        (Object.hasOwn(policy,'catalogPin') && policy.catalogPin!==catalogPin))
      throw Error('invalid policy or inconsistent catalog pin')
    const {draft,draftPin,requestPin:sourcePin,...facts}=await survey(sourceRequest)
    Object.assign(out,facts,{sourcePin})
    if (!draft) return out
    out.status='incomplete'
    const exchange={platform:draft.platform,draft,draftPin,catalog,catalogPin}
    out.match=match(exchange)
    out.integration=integrate({...exchange,additions,match:out.match})
    if (out.integration.status==='review') {
      out.draftCss=rewrite(files[stylesheet],out.integration.rows)
      out.preparation=prepare(request,out)
    }
    out.status=out.integration.status
    out.gaps=out.integration.gaps
  } catch (error) {out.gaps.push({reason:error.message})}
  return out
}

// This produces a candidate for Convert only. Generation still requires
// independent lint, remeasurement and a one-to-one source delta check.
function prepare(request,report) {
  const {source,environment,platform,revision,region,catalog,catalogPin,policy={}}=request
  const {entry,files}=source
  const [stylesheet]=environment.order
  const gaps=[], bindings=[]
  if (report.integration.additions.length)
    return {gaps:report.integration.additions.map(({occurrence})=>({occurrence,reason:'requires externally reviewed snapshot'}))}

  const purposes=new Map()
  function visit(node,path) {
    if (typeof node==='string') {
      if (!purposes.has(node)) purposes.set(node,[])
      purposes.get(node).push(path)
    } else if (node && typeof node==='object' && !Array.isArray(node)) {
      for (const [key,value] of Object.entries(node))
        visit(value,path+'/'+key.replaceAll('~','~0').replaceAll('/','~1'))
    }
  }
  visit(catalog.purposes,'/purposes')
  for (const [i,row] of report.integration.rows.entries()) {
    const {occurrence,owner,selectors,property,condition}=row
    const choices=purposes.get('{'+owner+'}') ?? []
    const observations=report.observations.rows.filter(r=>r.occurrence===occurrence)
    const part=observations.find(r=>r.status==='winner' && r.visible)?.part
    const [selector]=selectors
    const expected=environment.samples.map(s=>s.id)
    const parsed=selectorState(selector)
    if (row.status!=='review' || selectors.length!==1 || !parsed || parsed.base!==row.part ||
        row.state.length>1 || parsed.state!==(row.state[0] ?? 'default') || media(row)===null || !part || observations.length!==expected.length ||
        new Set(expected).size!==expected.length || expected.some(id=>!observations.some(r=>r.sample===id)) ||
        observations.some(r=>r.status!=='inactive' && (r.part!==part || !r.visible))) {
      gaps.push({occurrence,reason:'need one visible part, a winning sample and distinct observations'})
    } else if (choices.length!==1 || !/^\/purposes(?:\/[\w-]+)+$/.test(choices[0])) {
      gaps.push({occurrence,reason:'need one independent catalog purpose',owner,choices})
    } else {
      bindings.push({part,state:parsed.state,pointer:'/styles/'+i+'/role',selector,property,
        purpose:choices[0],...(media(row) && {condition})})
    }
  }
  if (gaps.length) return {gaps}
  return {gaps,input:{source:files[entry],entry,stylesheet,css:report.draftCss,platform,
    bindings,revision,region,catalog,policy:{...policy,catalogPin}}}
}
