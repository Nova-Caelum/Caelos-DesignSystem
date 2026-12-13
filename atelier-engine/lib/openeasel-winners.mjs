// An authored occurrence can support one binding in each sample. Preserve
// the original observation and its gaps so callers can replay the same evidence.
export function checkWinners(result, browser, samples, bindings, terminals) {
  const gaps = [...result.gaps]
  if (result.browser !== browser) gaps.push({reason:'browser revision mismatch'})
  for (const {id} of samples) {
    const seen = new Set()
    for (const [i,{part,property,selector,state}] of bindings.entries()) {
      const {token,css} = terminals[i]
      const matches = result.rows.filter(r=>r.sample===id && r.part===part && r.property===property &&
        r.file==='source.css' && r.status==='winner' && r.occurrence && r.winner===r.occurrence && r.visible &&
        state==='default' && !r.state.length && !r.condition.length && r.selectors.length===1 &&
        r.selectors[0]===selector && r.value.replace(/\s/g,'')==='var('+token+')' && r.resolved===css)
      if (matches.length!==1 || seen.has(matches[0].occurrence))
        gaps.push({part,property,id,reason:'missing distinct visible declaration or terminal mismatch'})
      else seen.add(matches[0].occurrence)
    }
  }
  return {...result,gaps,status:gaps.length?'incomplete':'clean'}
}
