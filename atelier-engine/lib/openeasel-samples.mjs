export function sampleTree(input, conversion, host) {
  if (![host.id,host.label].every(s=>typeof s==='string' && s.trim()) ||
      typeof host.disabled !== 'boolean') throw Error('invalid observation inputs')
  const classes = new Map()
  for (const row of conversion.evidence.filter(r=>r.kind==='unchecked class')) {
    classes.set(row.node, input.source.slice(row.start,row.end).slice(11,-1))
  }
  function visit({tag,id,bindings,text,children}) {
    const attrs = {}
    if (classes.has(id)) attrs.class = classes.get(id)
    if (bindings.includes('disabled') && host.disabled) attrs.disabled = ''
    if (bindings.includes('current') && host.current) attrs['aria-current'] = 'page'
    if (bindings.includes('name')) attrs['aria-label'] = host.name
    if (bindings.includes('title') && host.hint) attrs.title = host.hint
    return {tag,part:id,attrs,text:text ? host.label : '',children:children.map(visit)}
  }
  return visit(conversion.ir.recipe.root)
}
