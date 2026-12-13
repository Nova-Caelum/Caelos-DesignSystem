import {rawSelector,applies} from './openeasel-states.mjs'
import { media } from './openeasel-lint.mjs'

function active(binding,width) {
  const guard=media(binding)
  if (!guard) return guard===''
  const [,direction,limit]=/\((min|max)-width: (\d+)px\)/.exec(guard)
  return direction==='min' ? width>=Number(limit) : width<=Number(limit)
}

// Qualified rules outrank a bare class. Break ties in source order.
// A condition cannot be justified by an inactive observation alone.
export function checkWinners(result, browser, samples, bindings, terminals) {
  const gaps = [...result.gaps]
  if (result.browser !== browser) gaps.push({reason:'browser revision mismatch'})
  const witnessed = new Set(), identities = new Map()
  for (const sample of samples) {
    const {id,width}=sample
    const enabledAt=b=>active(b,width) && applies(b,sample)
    const seen = new Set()
    const rows = bindings.map((binding,i)=>{
      const {selector,property}=binding
      const matches = result.rows.filter(r=>r.sample===id && r.property===property && r.file==='source.css' &&
        r.occurrence && rawSelector(r)?.state===binding.state && media(r)===media(binding) && r.selectors.length===1 &&
        r.selectors[0]===selector && r.value.replace(/\s/g,'')==='var('+terminals[i].token+')')
      return matches.length===1 ? matches[0] : null
    })
    for (const [i,binding] of bindings.entries()) {
      const {part,property}=binding, row=rows[i]
      const eligible=b=>b.part===part && b.property===property && enabledAt(b)
      const qualified=bindings.findLastIndex(b=>b.state!=='default' && eligible(b))
      const winner=qualified===-1 ? bindings.findLastIndex(eligible) : qualified
      const enabled=enabledAt(binding)
      if (winner===i) witnessed.add(i)
      if (media(binding)===null || !row || seen.has(row.occurrence) ||
          (identities.has(i) && identities.get(i)!==row.occurrence) ||
          (enabled ? row.part!==part || !row.visible || !rows[winner] || row.winner!==rows[winner].occurrence ||
            (winner===i ? row.status!=='winner' || row.resolved!==terminals[i].css : row.status!=='loser')
            : row.status!=='inactive' || row.part!==null || row.winner!==null)) {
        gaps.push({part,property,id,reason:'missing distinct visible declaration or terminal mismatch'})
      } else {
        identities.set(i,row.occurrence)
        seen.add(row.occurrence)
      }
    }
  }
  if (!gaps.length) for (const [i,{part,property}] of bindings.entries()) if (!witnessed.has(i))
    gaps.push({part,property,reason:'no sampled winning width'})
  return {...result,gaps,status:gaps.length?'incomplete':'clean'}
}
