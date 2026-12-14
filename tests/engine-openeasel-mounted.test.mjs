import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {observeMounted} from '../atelier-engine/lib/openeasel-survey.mjs'
import {inspectMountedRoles,match} from '../atelier-engine/lib/openeasel-match.mjs'
import {phone} from './fixtures/openeasel-views.mjs'
import {practice} from './fixtures/openeasel-analysis.mjs'

const load = createRequire(import.meta.url)

test('mounted evidence binds a real sheet, keeps competing rules and never authorizes generation',async () => {
  const files = {
    'view.css':'@import "./parts.css"; .row{color:#123456} @media (min-width:600px){.row{padding:4px}}',
    'parts.css':'.row{color:#123456} .unused{font-size:10px}'
  }
  const build = await load('esbuild').build({
    entryPoints:['view.css'],bundle:true,write:false,sourcemap:'external',outfile:'view.out.css',
    plugins:[{name:'fixture',setup(api){
      api.onResolve({filter:/.*/},args => ({path:args.path.replace(/^\.\//,''),namespace:'repo'}))
      api.onLoad({filter:/.*/},args => ({contents:files[args.path],loader:'css'}))
    }}]
  })
  const css = build.outputFiles.find(f => f.path.endsWith('.css')).text
  const map = JSON.parse(build.outputFiles.find(f => f.path.endsWith('.map')).text)
  const request = {revision:'practice-v1',platform:'desktop',source:{entry:'view.css',files},
    sample:'narrow',root:'main',sheet:'#exact',css,map}
  const browser = await load('playwright').chromium.launch()
  try {
    const page = await browser.newPage({offline:true,viewport:phone})
    await page.setContent('<!doctype html><style>.row{color:#123456}</style><style id="exact">'+css+
      '</style><main><button class="row" data-part="title">Same</button>'+
      '<button class="row" data-part="icon" disabled>Same</button></main>')
    const first = await observeMounted(page,request)
    assert.equal(first.status,'diagnostic')
    assert.equal(first.elements[2].disabled,true)
    assert.equal(first.declarations.length,4)
    assert.equal(first.rows.length,4)
    assert.equal(new Set(first.rows.map(r => r.occurrence)).size,2)
    assert.equal(first.gaps.filter(g => g.range).length,0)
    const {catalog} = practice().input
    assert.throws(()=>match({platform:'desktop',catalog,draft:first}),/invalid survey/)
    const role = catalog.paint.desktop.title.$extensions['app.caelos']
    role.variant = ['.row']
    const probe = () => inspectMountedRoles(first,catalog).results.map(r => r.candidates)
    assert.deepEqual(probe(),[['paint.desktop.title'],['paint.desktop.title'],[],[]])
    catalog.paint.desktop.duplicate = structuredClone(catalog.paint.desktop.title)
    assert.ok(probe().every(a => !a.length))
    catalog.paint.desktop.duplicate.$extensions['app.caelos'].platform = 'mobile'
    catalog.paint.desktop.title.$value = '{missing}'
    assert.ok(probe().every(a => !a.length))
    await page.setViewportSize({width:phone.height,height:phone.width})
    const wide = await observeMounted(page,{...request,sample:'wide'})
    assert.equal(wide.rows.length,6)
    assert.equal(wide.renderer.width,phone.height)
    for (const change of [{platform:null},{root:'button'},{sheet:'style'},{css:css+' '},
      {map:{...map,sourcesContent:[]}}, {map:{...map,sources:map.sources.slice(1)}}])
      await assert.rejects(observeMounted(page,{...request,...change}))
    const missing = await observeMounted(page,{...request,map:{...map,mappings:''}})
    assert.equal(missing.rows.length,0)
    assert.equal(missing.gaps.filter(g => g.range).length,6)
  } finally {
    await browser.close()
  }
})
