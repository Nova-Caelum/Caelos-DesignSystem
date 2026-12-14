import {isDeepStrictEqual as same} from 'node:util'
import {SourceMap} from 'node:module'
import {extract,runtimeScope} from './openeasel-closure.mjs'
import {hash} from './openeasel-hash.mjs'

// A trusted harness provides an isolated, settled page and the exact build
// artifacts. Never execute submitted code here. Matched rules can lose the
// cascade. These observations must never satisfy the survey receipt contract.
function declarationIndex(source, map, css, build) {
  const closure = extract(source)
  const declarations = closure.places.filter(p => p.kind === 'css')
  const offsets = new Map()
  const index = new Map()
  if (map.version !== 3 || map.sourceRoot || map.sections ||
      new Set(map.sources).size !== map.sources.length) throw Error('need a flat map with unique source names')
  for (const [i, name] of map.sources.entries()) {
    const file = name.replace(/^repo:/, '')
    if (!Object.hasOwn(source.files, file)) continue
    const text = source.files[file]
    if (text !== map.sourcesContent?.[i] || offsets.has(file)) throw Error('ambiguous or stale stylesheet source')
    offsets.set(file, [0, ...Array.from(text.matchAll(/\n/g), m => m.index + 1)])
  }
  for (const p of declarations) {
    if (!offsets.has(p.file)) throw Error('stylesheet missing from map')
    const key = JSON.stringify([p.file,p.start,p.property])
    if (index.has(key)) throw Error('ambiguous source span')
    index.set(key,p)
  }
  const lines = css.split('\n')
  const positions = new SourceMap(map)
  function locate({range:{startLine,startColumn},name}) {
    const at = positions.findEntry(startLine,startColumn)
    const file = at.originalSource?.replace(/^repo:/, '')
    const line = offsets.get(file)?.[at.originalLine]
    // esbuild can map the start of indentation. Never borrow the previous
    // property's segment, even if the property name happens to be identical.
    if (at.generatedLine !== startLine || at.generatedColumn > startColumn ||
        lines[startLine].slice(at.generatedColumn,startColumn).trim()) return
    if (at.originalSource && line == null && !offsets.has(file)) return {external:file}
    if (line == null) return
    return index.get(JSON.stringify([file,line + at.originalColumn,name]))
  }
  const runtime = build && runtimeScope(closure,{inputs:build.inputs,maps:[map,build.scriptMap]})
  return {declarations, gaps:[...closure.gaps], locate,runtime}
}

async function nodes(session, selector, parent) {
  const {nodeIds} = await session.send('DOM.querySelectorAll',{nodeId:parent,selector})
  return nodeIds
}

async function bind(session, headers, root, sheet, css, doc) {
  const roots = await nodes(session,root,doc)
  const styles = await nodes(session,sheet,doc)
  if (roots.length !== 1 || styles.length !== 1) throw Error('need one root and one stylesheet owner')
  const {node} = await session.send('DOM.describeNode',{nodeId:styles[0]})
  const scope = headers.filter(h => h.ownerNode === node.backendNodeId)
  if (node.nodeName !== 'STYLE' || scope.length !== 1 || scope[0].disabled) throw Error('unexpected stylesheet owner')
  const {styleSheetId} = scope[0]
  if ((await session.send('CSS.getStyleSheetText',{styleSheetId})).text !== css) throw Error('stale compiled CSS')
  return {styleSheetId, ids:[roots[0], ...await nodes(session,'*',roots[0])]}
}

export async function observeMounted(page, request) {
  const {source,revision,platform,sample,root,sheet,css,map} = structuredClone(request)
  if (!['desktop','mobile'].includes(platform) ||
      ![revision,sample,root,sheet,css].every(s => typeof s === 'string' && s.trim())) throw Error('missing observation scope')
  const {declarations,gaps,locate,runtime} = declarationIndex(source,map,css,structuredClone(request.build))
  const session = await page.context().newCDPSession(page)
  try {
    const headers = []
    session.on('CSS.styleSheetAdded',({header}) => headers.push(header))
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    const doc = (await session.send('DOM.getDocument',{depth:0})).root.nodeId
    const {styleSheetId,ids} = await bind(session,headers,root,sheet,css,doc)
    const renderer = await page.evaluate(() => ({
      width:innerWidth,height:innerHeight,dpr:devicePixelRatio,
      dark:matchMedia('(prefers-color-scheme: dark)').matches,
      reduced:matchMedia('(prefers-reduced-motion: reduce)').matches
    }))
    renderer.browser = page.context().browser()?.version()
    const describe = () => page.locator(root).evaluate(el => [el,...el.querySelectorAll('*')].map(n => ({
      tag:n.localName,part:n.getAttribute('data-part'),role:n.getAttribute('role'),
      current:n.getAttribute('aria-current'),disabled:n.matches(':disabled'),
      visible:!!n.getClientRects().length && n.checkVisibility({opacityProperty:true,visibilityProperty:true}),
      classes:n.getAttribute('class')
    })))
    const elements = await describe()
    if (elements.length !== ids.length) throw Error('inconsistent root')
    const rows = [], external = [], seen = new Set()
    // Ordinals identify elements within this snapshot only, never host keys.
    for (const [ordinal,nodeId] of ids.entries()) {
      const {matchedCSSRules = []} = await session.send('CSS.getMatchedStylesForNode',{nodeId})
      for (const {rule} of matchedCSSRules) {
        if (rule.styleSheetId !== styleSheetId || rule.origin !== 'regular') continue
        if (rule.containerQueries?.length ||
            rule.scopes?.length || rule.supports?.some(s => s.active !== true)) {
          gaps.push({ordinal,reason:'unresolved rule condition'})
          continue
        }
        if (rule.media?.length && !await page.evaluate(queries => queries.every(
          query => matchMedia(query).matches),rule.media.map(m => m.text))) continue
        for (const prop of rule.style.cssProperties) {
          if (!prop.range || prop.disabled || prop.implicit) continue
          const p = locate(prop)
          if (p?.external) {
            external.push({ordinal,file:p.external,range:prop.range})
            continue
          }
          if (!p) {
            gaps.push({ordinal,property:prop.name,range:prop.range,reason:'unmapped declaration'})
            continue
          }
          if (prop.parsedOk === false) {
            gaps.push({ordinal,occurrence:p.occurrence,property:prop.name,range:prop.range,
              reason:'browser rejected declaration'})
            continue
          }
          const key = JSON.stringify([ordinal,p.occurrence])
          if (seen.has(key)) throw Error('duplicate mapped application')
          seen.add(key)
          rows.push({ordinal,occurrence:p.occurrence,range:prop.range})
        }
      }
    }
    const end = await bind(session,headers,root,sheet,css,doc)
    if (end.styleSheetId !== styleSheetId || !same(end.ids,ids) || !same(elements,await describe()))
      throw Error('mount changed during observation')
    const pins = {source:hash(source),css:hash(css),map:hash(map)}
    return {kind:'matched-rules',status:'diagnostic',revision,platform,sample,root,sheet,
      renderer,pins,elements,declarations,rows,external,gaps,...(runtime && {runtime})}
  } finally {
    await session.detach()
  }
}
