import {responsive} from './openeasel-responsive.mjs'
import {hash} from '../../atelier-engine/lib/openeasel-hash.mjs'

export function interactions() {
  const {run,name,analysis,deferrals}=responsive()
  const {source,catalog,environment}=analysis
  const {sys,paint,purposes}=catalog
  delete sys.desktop.alt
  delete paint.desktop.alt
  delete purposes.alt
  environment.renderer={colorScheme:'dark',deviceScaleFactor:2,reducedMotion:'reduce'}
  const [base]=environment.samples
  environment.samples=[base]
  const rules=[source.files['view.css'].split('@')[0]]
  for (const [state,pseudo,action,color] of [
    ['hover','hover','hover','#123456'],
    ['focus','focus-visible','focus','#339966'],
    ['pressed','active','press','#aabbcc'],
    ['disabled','disabled',null,'#888888']
  ]) {
    const terminal=sys.desktop[state]=structuredClone(sys.desktop.ink)
    terminal.$value=color
    const role=paint.desktop[state]=structuredClone(paint.desktop.title)
    role.$value='{sys.desktop.'+state+'}'
    role.$extensions['app.caelos'].state=[state]
    purposes[state]='{paint.desktop.'+state+'}'
    rules.push('.title:'+pseudo+'{color:'+color+'}')
    environment.samples.push({...base,id:state,...(action ? {action:{part:'n2',type:action}}
      : {host:{...base.host,disabled:true}})})
  }
  source.files['view.css']=rules.join('\n')
  analysis.catalogPin=hash(catalog)
  return {run,name,analysis,deferrals}
}

// Independent expected mapping for the distribution rebuild only.
export function expectedInput() {
  const {analysis}=interactions()
  const {catalog,catalogPin,region,platform,source,revision}=analysis
  const bindings=[],rules=[]
  for (const [i,[state,role,suffix]] of [
    ['default','title',''],['hover','hover',':hover'],['focus','focus',':focus-visible'],
    ['pressed','pressed',':active'],['disabled','disabled',':disabled']
  ].entries()) {
    const selector='.title'+suffix
    bindings.push({part:'n2',state,selector,pointer:'/styles/'+i+'/role',property:'color',purpose:'/purposes/'+role})
    rules.push(selector+'{color:var(--paint-desktop-'+role+')}')
  }
  return {source:source.files[source.entry],entry:source.entry,stylesheet:'view.css',revision,region,
    platform,catalog,policy:{catalogPin},bindings,css:rules.join('\n')}
}
