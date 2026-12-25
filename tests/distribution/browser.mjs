import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fixtureFile } from './inputs.mjs';
import { hash as pin } from '../../atelier-engine/lib/openeasel-lint.mjs';
import { pathToFileURL } from 'node:url';
import { outsideVault } from '../../atelier-engine/lib/openeasel-package.mjs';

const limits = { networkRequests:0, inferenceUSD:0, deadlineMs:180000, actionMs:3500, retries:0 };
const read = file => readFileSync(file,'utf8');
const json = (file,value) => writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const items = [
  {id:'alpha', label:'Same',disabled:false}, {id:'locked',label:'Off',disabled:true},
  {id:'omega', label:'Same',disabled:false},
];
const props = {items, label:'Choices', active:'alpha'};
const modes = [[360,false],[780,false],[360,true]].map(([width,touch]) => ({
  name:(touch ? 'touch-' : 'keyboard-') + width, width, touch,
}));
const height = 780;

// Bundled into each isolated consumer. All selection, dialog and recovery state
// belongs to this test host, outside Practice and the public source fragment.
function host(React, hydrateRoot, flushSync, Component, initial) {
  const mount = document.querySelector('main');
  const panel = document.querySelector('#return');
  const original = mount.firstChild;
  const initialNodes = [...mount.querySelectorAll('button')];
  const buttons = () => [...mount.querySelectorAll('button')];
  const api = window.probe = {calls:[], errors:[], ready:false, openNext:false, mode:'normal', log:[]};
  for (const name of ['keydown','keyup','click','pointerdown','pointerup','focusin','focusout','touchstart']) {
    document.addEventListener(name, e => api.log.push({
      name,key:e.key, pointer:e.pointerType, index:buttons().indexOf(e.target), trusted:e.isTrusted,
    }),true);
  }
  let opener;
  panel.onclick = () => { panel.hidden = true; opener.focus(); };
  panel.onkeydown = e => { if (e.key === 'Escape') panel.click(); };
  function onSelect(value) {
    api.calls.push(api.mode === 'wrong-id' ? 'omega' : value);
    if (api.mode === 'double') api.calls.push(value);
    if (api.openNext) {
      api.openNext = false;
      opener = document.activeElement;
      panel.hidden = false;
      panel.focus();
    }
  }
  function Host({items}) {
    React.useEffect(() => { api.ready = true; },[]);
    return React.createElement(Component,{...initial,items,onSelect});
  }
  const tree = rows => React.createElement(Host,{items:rows});
  const root = hydrateRoot(mount,tree(initial.items),{onRecoverableError:e => api.errors.push(String(e))});
  api.reorder = reverse => flushSync(() => root.render(tree(reverse ? [...initial.items].reverse() : initial.items)));
  api.state = () => {
    const nodes = buttons();
    const rect = element => {
      const {x,y,width,height} = element.getBoundingClientRect();
      return [x,y,width,height];
    };
    return {
      navRetained:mount.firstChild === original,
      order:nodes.map(node => initialNodes.indexOf(node)),
      focus:nodes.indexOf(document.activeElement), panelFocus:document.activeElement === panel,
      panelVisible:!panel.hidden, active:nodes.findIndex(node => node.matches(':active')),
      hover:nodes.findIndex(node => node.matches(':hover')),
      focusVisible:nodes.findIndex(node => node.matches(':focus-visible')),
      bounds:[mount.firstChild,...nodes,panel].map(rect),
      disabled:nodes.map(node => node.disabled), colors:nodes.map(node => getComputedStyle(node).color),
      calls:[...api.calls],errors:[...api.errors], dpr:devicePixelRatio,dark:matchMedia('(prefers-color-scheme: dark)').matches,
    };
  };
}

async function compile({app, baseline, fixture, imported, esbuild, directory}) {
  const dep = createRequire(join(app,'package.json'));
  const React = dep('react');
  const {renderToString} = dep('react-dom/server');
  const component = imported ? 'Choices' : 'Practice';
  let Component, source;
  if (baseline && imported) {
    // Only the fixed public fixture is executable. The handoff supplies no code or paths.
    const folder = mkdtempSync(join(app,'baseline-'));
    for (const file of ['view.jsx','view.css']) {
      writeFileSync(join(folder,file),fixture[file],{flag:'wx'});
    }
    const entry = './'+relative(app,join(folder,'view.jsx'));
    const outdir = join(folder,'ssr');
    esbuild.buildSync({absWorkingDir:app,entryPoints:[entry],outdir,bundle:true,packages:'external',
      jsx:'automatic',format:'esm',platform:'node'});
    Component = (await import(pathToFileURL(join(outdir,'view.js')))).View;
    source = 'import {View as Component} from '+JSON.stringify(entry)+';';
  } else if (baseline) {
    source = 'function Component({label,items,onSelect}) { return ('+fixture.source+'); }';
    const module = esbuild.transformSync('export default function factory(React) {'+source+'return Component;}', {
      loader:'jsx', format:'esm', jsx:'transform',
    });
    Component = (await import('data:text/javascript;base64,'+Buffer.from(module.code).toString('base64'))).default(React);
  } else {
    const entry = realpathSync(dep.resolve('caelos-design-system-catalog/components/desktop'));
    assert.equal(entry,join(app,'node_modules/caelos-design-system-catalog/generated/compiled/index.js'));
    Component = (await import(pathToFileURL(entry)))[component];
    source = 'import {'+component+' as Component} from "caelos-design-system-catalog/components/desktop";';
  }
  const ssr = renderToString(React.createElement(Component,{...props,onSelect(){}}));
  assert.match(ssr,baseline ? /class="title"/ : /class="oe-[a-f0-9]+-1"/);
  const imports = [
    'import React from "react";',
    'import {hydrateRoot} from "react-dom/client";',
    'import {flushSync} from "react-dom";',
    baseline && imported ? '' : 'import "caelos-design-system-catalog/tokens.css";',
    baseline && !imported ? 'import "./fixture-tokens.css";' : '',
    source,
    '('+host.toString()+')(React,hydrateRoot,flushSync,Component,'+JSON.stringify(props)+');',
  ].join('\n');
  const build = esbuild.buildSync({absWorkingDir:app,stdin:{loader:'jsx',resolveDir:app,contents:imports},
    jsx:imported ? 'automatic' : 'transform', write:false, bundle:true, platform:'browser', outdir:'bundle', metafile:true, format:'iife',
    define:{'process.env.NODE_ENV':'"development"'}});
  const inputs = Object.keys(build.metafile.inputs);
  assert.equal(inputs.some(name => name.endsWith('/compiled/scoped/components.js')), !baseline);
  assert.equal(inputs.some(name => name.endsWith('/generated/components.css')), !baseline);
  assert(!inputs.some(name => name.startsWith('../') || name.startsWith('/')));
  const js = build.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = build.outputFiles.find(file => file.path.endsWith('.css')).text + (baseline && !imported ? '\n'+fixture.css : '');
  if (imported) {
    for (const file of ['view.jsx','view.css']) {
      assert.equal(inputs.some(path => path.endsWith('/'+file)), baseline);
    }
    if (baseline) {
      assert.match(css,/\.title\s*\{\s*color:\s*#123456;?\s*\}/);
      assert(!css.includes('--paint-desktop-title'));
    } else {
      assert.match(css,/--paint-desktop-title:\s*#123456;/);
      assert(css.includes('var(--paint-desktop-title)'));
    }
  } else {
    assert.equal(css.match(/--ink-shared-title:\s*([^;\s}]+)/)?.[1], fixture.catalog.ink.shared.title.$value);
  }
  writeFileSync(join(directory,'ssr.html'),ssr);
  writeFileSync(join(directory,'bundle.css'),css);
  json(join(directory,'bundle-inputs.json'),{inputs,js:hash(js),css:hash(css),ssr:hash(ssr)});
  return {ssr,js,css};
}

function comparePNG(PNG, left, right) {
  const a = PNG.sync.read(left), b = PNG.sync.read(right);
  assert.deepEqual([a.width,a.height],[b.width,b.height]);
  if (a.data.equals(b.data)) return 0;
  let count = 0;
  for (let i=0; i<a.data.length; i+=4) {
    if (a.data.readUInt32LE(i) !== b.data.readUInt32LE(i)) count++;
  }
  return count;
}
// This fixture uses native buttons with in-box feedback. Reject a change
// elsewhere in the frame, including removal of focus from another button.
// Nonzero pixels are necessary here, never a perceptual or approval threshold.
function controlDelta(PNG,left,right,state,next,index) {
  const [x,y,width,height]=state.bounds[index+1];
  assert.deepEqual(state.bounds[index+1],next.bounds[index+1],'button moved');
  assert.equal(state.order[index],next.order[index],'button identity changed');
  assert.equal(state.disabled[index],false);
  assert.equal(state.dpr,next.dpr);
  const a=PNG.sync.read(left), b=PNG.sync.read(right);
  assert.deepEqual([a.width,a.height],[b.width,b.height]);
  const scale=state.dpr;
  const x0=Math.ceil(x*scale), y0=Math.ceil(y*scale);
  const x1=Math.floor((x+width)*scale), y1=Math.floor((y+height)*scale);
  assert(x0>=0 && y0>=0 && x1<=a.width && y1<=a.height && x1>x0 && y1>y0);
  let count=0;
  for(let row=y0;row<y1;row++) for(let col=x0;col<x1;col++) {
    const i=4*(row*a.width+col);
    if(a.data.readUInt32LE(i)!==b.data.readUInt32LE(i)) count++;
  }
  return count;
}
function requireFeedback(changed,name) {
  assert(changed>0,'no button feedback for '+name);
  return changed;
}
function compareCalls(expected, actual) { assert.deepEqual(actual,expected,'callback payload/count mismatch'); }
function compareFrames(PNG, left, right) {
  const changed = comparePNG(PNG,left,right);
  assert.equal(changed,0,'unexpected changed pixels: '+changed);
}

async function scenario({browser,compiled,folder,mode,baseline,PNG,deadline,interactive}) {
  mkdirSync(folder);
  const {width} = mode;
  const context = await browser.newContext({
    viewport:{width,height},deviceScaleFactor:2,hasTouch:mode.touch,isMobile:mode.touch,
    offline:true, serviceWorkers:'block', reducedMotion:'reduce',colorScheme:interactive?'dark':'light',locale:'en-US',
  });
  const requests = [], errors = [], frames = {}, probes = {};
  await context.route('**/*',route => { requests.push(route.request().resourceType()); return route.abort(); });
  await context.tracing.start({screenshots:true,snapshots:true,sources:false});
  const page = await context.newPage();
  page.setDefaultTimeout(limits.actionMs);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', item => { if (['error','warning'].includes(item.type())) errors.push(item.text()); });
  const states = {};
  let expected = [], order = [0,1,2];
  const inspect = () => page.evaluate(() => window.probe.state());
  const frame = async (name, checks={}) => {
    assert(Date.now() < deadline, 'browser proof deadline');
    const state = await inspect();
    states[name] = state;
    assert.equal(state.navRetained,true,'hydration replaced SSR content');
    assert.deepEqual(state.errors,[]);
    assert.deepEqual(state.order,order,'item identity changed');
    const colors = items.map((item,i) => {
      if (interactive) {
        if (item.disabled) return 'rgb(136, 136, 136)';
        if (state.active===i) return 'rgb(170, 187, 204)';
        if (state.focusVisible===i) return 'rgb(51, 153, 102)';
      }
      return 'rgb(18, 52, 86)';
    });
    assert.deepEqual(state.colors,colors,name+' state colors');
    assert.deepEqual(state.disabled,[false,true,false]);
    assert.equal(state.dpr,2);
    assert.equal(state.dark,interactive);
    compareCalls(expected,state.calls);
    for (const [key,value] of Object.entries(checks)) assert.deepEqual(state[key],value,name+' '+key);
    const file = join(folder,name+'.png');
    await page.screenshot({path:file,scale:'device',animations:'disabled',timeout:limits.actionMs});
    frames[name] = file;
  };
  const locate = index => page.locator('nav button').nth(index);
  const point = async index => {
    const {x,y,width,height} = await locate(index).boundingBox();
    return [x+width/2,y+height/2];
  };
  const key = value => page.keyboard.press(value);
  const reorder = async reverse => {
    await page.evaluate(value => window.probe.reorder(value), reverse);
    order = [...order].reverse();
  };
  const delta = (first,last) => comparePNG(PNG,readFileSync(frames[first]),readFileSync(frames[last]));
  try {
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<main>'+compiled.ssr+'</main><button id="return" hidden>Return</button>');
    await page.addStyleTag({content:compiled.css});
    await page.addScriptTag({content:compiled.js});
    await page.waitForFunction(() => window.probe?.ready === true);
    assert.equal(await page.getByRole('navigation',{name:'Choices'}).count(),1);
    assert.equal(await page.getByRole('button',{name:'Same'}).count(),2);
    await frame('idle',{focus:-1,active:-1});
    if (mode.touch) {
      const tap = async index => {
        await page.touchscreen.tap(...await point(index));
        // Chromium may retain :active past touchend. Sample released frames
        // only after release, and fail if the state sticks.
        await page.waitForFunction(() => !document.querySelector('nav button:active'));
        assert.equal((await inspect()).active,-1,'button still active after tap');
      };
      await tap(2); expected.push('omega'); await frame('tap-last');
      await tap(1); await frame('tap-disabled');
      await reorder(true); await frame('touch-reordered');
      await tap(0); expected.push('omega'); await frame('tap-first');
      await tap(2); expected.push('alpha'); await frame('tap-other');
      assert(await page.evaluate(() => window.probe.log.some(e => e.name === 'touchstart' && e.trusted)));
    } else {
      await key('Tab'); await frame('tab-first',{focus:0,focusVisible:0});
      await page.keyboard.down('Enter'); expected.push('alpha'); await frame('enter-down',{focus:0});
      await page.keyboard.up('Enter'); await frame('enter-up',{focus:0,active:-1});
      await page.keyboard.down('Space'); await frame('space-down',{focus:0,active:0});
      await page.keyboard.up('Space'); expected.push('alpha'); await frame('space-up',{focus:0,active:-1});
      probes.spaceChangedPixels = delta('enter-up','space-down');
      assert(probes.spaceChangedPixels>0,'no visible Space press');
      assert.equal(delta('enter-up','space-up'),0,'Space did not restore idle appearance');
      await key('Tab'); await frame('skip-disabled',{focus:2,focusVisible:2});
      await page.keyboard.down('Space'); await frame('last-space-down',{focus:2,active:2});
      await page.keyboard.up('Space'); expected.push('omega'); await frame('last-space-up',{focus:2,active:-1});
      await key('Enter'); expected.push('omega'); await frame('select-last',{focus:2});
      await reorder(true); await frame('reverse',{focus:0});
      await key('Enter'); expected.push('omega'); await frame('select-reversed',{focus:0});
      await page.mouse.move(...await point(2)); await frame('pointer-hover',{active:-1,hover:2});
      if (interactive && !baseline) {
        // Equal rest and hover colors cannot prove which variable was used.
        // Probe only between frames, without altering the installed CSS.
        probes.hover = await locate(2).evaluate(node => {
          const name = '--paint-desktop-hover';
          const before = node.getAttribute('style');
          try {
            const focus = getComputedStyle(node).getPropertyValue('--paint-desktop-focus');
            node.style.setProperty(name,focus);
            return getComputedStyle(node).color;
          } finally {
            if (before === null) node.removeAttribute('style');
            else node.setAttribute('style',before);
          }
        });
        assert.equal(probes.hover,'rgb(51, 153, 102)');
        assert.equal((await inspect()).colors[2],'rgb(18, 52, 86)');
      }
      await page.mouse.down(); await frame('pointer-down',{focus:2,active:2,hover:2});
      await page.mouse.up(); expected.push('alpha'); await frame('pointer-up',{focus:2,active:-1,hover:2});
      probes.pointerChangedPixels = delta('pointer-down','pointer-up');
      assert(probes.pointerChangedPixels>0,'no visible pointer press');
      await page.mouse.click(...await point(1));
      await locate(1).evaluate(element => element.click());
      await frame('disabled');
      await page.evaluate(() => { window.probe.openNext = true; });
      await page.mouse.click(...await point(2)); expected.push('alpha');
      await frame('host-open',{panelFocus:true,panelVisible:true});
      await key('Escape'); await frame('host-restored',{focus:2,panelVisible:false});
      // React has committed the new order before Chromium necessarily updates
      // :hover. The stationary pointer must resolve to the last slot again.
      await reorder(false);
      await page.waitForFunction(() => document.querySelectorAll('nav button')[2].matches(':hover'));
      await frame('order-restored',{focus:0,hover:2});
      await key('Tab'); await frame('tab-after-restore',{focus:2});
      await key('Shift+Tab'); await frame('back-tab',{focus:0,focusVisible:0});
      // Exercise both modalities on each enabled identity. The earlier pointer
      // probe addressed alpha after reversal, now omega is back in slot two.
      await page.mouse.move(...await point(2));
      await frame('last-hover',{hover:2,active:-1});
      await page.mouse.down(); await frame('last-held',{focus:2,hover:2,active:2});
      await page.mouse.up(); expected.push('omega'); await frame('last-up',{focus:2,hover:2,active:-1});
      const local = (a,b,index) => controlDelta(PNG,readFileSync(frames[a]),readFileSync(frames[b]),states[a],states[b],index);
      probes.buttonPixels={};
      for (const [name,before,during,index,after] of [
        ['alpha-focus','idle','tab-first',0],
        ['omega-focus','idle','skip-disabled',2],
        ['alpha-space','enter-up','space-down',0,'space-up'],
        ['omega-space','skip-disabled','last-space-down',2,'last-space-up'],
        ['alpha-pointer','pointer-hover','pointer-down',2,'pointer-up'],
        ['omega-pointer','last-hover','last-held',2,'last-up'],
      ]) {
        probes.buttonPixels[name]=requireFeedback(local(before,during,index),name);
        if (after) assert.equal(local(before,after,index),0,name+' failed to restore appearance');
      }
      if (!baseline) {
        await key('Shift+Tab');
        const target = await inspect();
        assert.equal(items[target.order[target.focus]]?.id,'alpha','mutation target');
        compareCalls(expected,target.calls);
        for (const mutation of ['wrong-id','double']) {
          await page.evaluate(mode => {window.probe.mode = mode;},mutation);
          const offset = (await inspect()).calls.length;
          await key('Enter');
          const calls = (await inspect()).calls.slice(offset);
          assert.deepEqual(calls,mutation === 'wrong-id' ? ['omega'] : ['alpha','alpha']);
          assert.throws(() => compareCalls(['alpha'],calls),/callback payload\/count mismatch/);
          probes[mutation] = {calls,rejected:true};
        }
        const original = readFileSync(frames.idle);
        const altered = PNG.sync.read(original);
        altered.data[0] ^= 1;
        const mutation = PNG.sync.write(altered);
        writeFileSync(join(folder,'mutation-one-pixel.png'),mutation);
        assert.equal(comparePNG(PNG,original,mutation),1);
        assert.throws(() => compareFrames(PNG,original,mutation),/unexpected changed pixels: 1/);
        probes.singlePixelRejected = true;
        const outside=controlDelta(PNG,original,mutation,states.idle,states.idle,0);
        assert.throws(()=>requireFeedback(outside,'outside pixel'),/no button feedback/);
        probes.outsidePixelRejected=true;
      }
    }
    assert.deepEqual(requests,[]); assert.deepEqual(errors,[]);
    return {frames,states,probes};
  } finally {
    const events = await page.evaluate(() => window.probe?.log || []).catch(()=>[]);
    json(join(folder,'states.json'),{states,probes,events,requests,errors});
    await context.tracing.stop({path:join(folder,'trace.zip')});
    await context.close();
  }
}

export async function proveInstalled({checkout,run}) {
  checkout = outsideVault(checkout);
  run = outsideVault(run);
  const installed = JSON.parse(read(join(run,'result.json')));
  const evidence = mkdtempSync(join(run,'browser-'));
  const deadline = Date.now()+limits.deadlineMs;
  console.log('Installed browser evidence',evidence);
  const imported = installed.imported === true;
  const interactive = installed.interactive === true;
  const fixturePath = join(checkout,fixtureFile(imported,interactive));
  assert.equal(hash(readFileSync(fixturePath)),installed.fixture,'different public fixture');
  const fixtures = await import(pathToFileURL(fixturePath));
  const fixture = interactive ? fixtures.interactions().analysis.source.files : imported ? fixtures.practice().analysis.source.files : fixtures.scoped();
  if (imported) assert.equal(pin(fixture),installed.catalogProof.sourcePin,'different trusted module or stylesheet');
  const dep = createRequire(join(checkout,'package.json'));
  const oldTemp = process.env.TMPDIR;
  process.env.TMPDIR = evidence;
  const {chromium} = dep('playwright');
  const {PNG} = dep('playwright-core/lib/utilsBundle');
  const esbuild = dep('esbuild');
  const report = {evidence,limits,imported,interactive,catalogProof:installed.catalogProof,platform:installed.platform,subjects:{},fixture:installed.fixture,
    archive:installed.sha256,pin:installed.pin};
  let browser;
  try {
    browser = await chromium.launch({headless:true,timeout:15000,env:{PATH:process.env.PATH,HOME:evidence,TMPDIR:evidence}});
    report.chromium = browser.version();
    for (const kind of ['tarball','pinned']) {
      const app = outsideVault(join(run,kind,'app'));
      const lock = JSON.parse(read(join(app,'package-lock.json')));
      const pkg = lock.packages['node_modules/caelos-design-system-catalog'];
      assert.equal(pkg.resolved,installed.consumers[kind].resolved);
      assert(!pkg.link);
      const subject = join(evidence,kind);
      mkdirSync(subject);
      const builds = {};
      for (const name of ['source','installed']) {
        const directory = join(subject,name);
        mkdirSync(directory);
        builds[name] = await compile({app,baseline:name==='source',fixture,imported,esbuild,directory});
      }
      report.subjects[kind] = {};
      for (const mode of modes) {
        const execute = name => scenario({browser,compiled:builds[name],folder:join(subject,name,mode.name),
          mode,baseline:name==='source',PNG,deadline,interactive});
        const baseline = await execute('source');
        const candidate = await execute('installed');
        assert.deepEqual(Object.keys(candidate.frames),Object.keys(baseline.frames));
        const names = Object.keys(baseline.frames);
        for (const frame of names) {
          const expected = baseline.states[frame];
          const actual = candidate.states[frame];
          compareCalls(expected.calls,actual.calls);
          assert.deepEqual(expected.bounds,actual.bounds,'layout mismatch '+frame);
          assert.deepEqual(expected,actual,'state mismatch '+frame);
          const left = readFileSync(baseline.frames[frame]);
          const right = readFileSync(candidate.frames[frame]);
          assert.equal(left.readUInt32BE(16), mode.width*2);
          assert.equal(left.readUInt32BE(20), 780*2);
          compareFrames(PNG,left,right);
        }
        report.subjects[kind][mode.name] = {names,matched:names.length,changedPixels:0,
          boundsExact:true,callbacksExact:true,hydrated:true,probes:candidate.probes};
        json(join(evidence,'progress.json'),report);
        console.log(kind,mode.name,names.length,'exact frame pairs');
      }
    }
    report.elapsedMs = limits.deadlineMs - (deadline-Date.now());
    assert(report.elapsedMs < limits.deadlineMs);
    json(join(evidence,'result.json'),report);
    return report;
  } finally {
    await browser?.close();
    if (oldTemp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = oldTemp;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [checkout,run] = process.argv.slice(2);
  const result = await proveInstalled({checkout,run});
  console.log('Elapsed',result.elapsedMs,'ms');
}
