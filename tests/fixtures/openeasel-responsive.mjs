import {practice} from './openeasel-analysis.mjs'
import {hash} from '../../atelier-engine/lib/openeasel-lint.mjs'

export const cutoff=600
export const widths=[cutoff-1,cutoff,cutoff+1]
export const guard=direction=>'@media ('+direction+'-width: '+cutoff+'px)'
export function responsive(direction='min') {
  const job=practice()
  const {input,analysis,environment}=job
  const {catalog,bindings,stylesheet}=input
  const tone=catalog.sys.desktop.ink
  const alt=structuredClone(tone)
  alt.$value=tone.$value.slice(0,1)+tone.$value.slice(1).split('').reverse().join('')
  catalog.sys.desktop.alt=alt
  const condition=[guard(direction)]
  const role=structuredClone(catalog.paint.desktop.title)
  role.$value=role.$value.replace('.ink}', '.alt}')
  role.$extensions['app.caelos'].condition=condition
  catalog.paint.desktop.alt=role
  catalog.purposes.alt=catalog.purposes.title.replace('.title}', '.alt}')
  bindings.push({...bindings[0],condition,pointer:'/styles/1/role',purpose:'/purposes/alt'})
  const rule=css=>condition[0]+'{'+css+'}'
  const files=analysis.source.files
  files[stylesheet]+=rule(files[stylesheet].replace(tone.$value,alt.$value))
  input.css+=rule(input.css.replace('--paint-desktop-title','--paint-desktop-alt'))
  input.policy.catalogPin=analysis.catalogPin=hash(catalog)
  analysis.catalog=structuredClone(catalog)
  job.additions=analysis.additions=[]
  environment.samples=widths.map(width=>({...environment.samples[0],id:'at'+width,width}))
  return job
}
