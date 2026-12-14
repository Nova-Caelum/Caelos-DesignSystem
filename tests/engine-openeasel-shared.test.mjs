import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hash} from '../atelier-engine/lib/openeasel-hash.mjs';
import {discoverSharedRecipe,unknownSharedPlatforms} from '../atelier-engine/lib/openeasel-shared.mjs';
import {sharedLibrary} from '../atelier-engine/lib/openeasel-generate.mjs';
import {palette} from '../atelier-engine/lib/openeasel-project.mjs';

const directory = new URL('../token_catalog/',import.meta.url);
const read = path => JSON.parse(readFileSync(path,'utf8'));
const tiersOf = () => Object.fromEntries(readdirSync(directory)
  .filter(name => name.endsWith('.tokens.json') && !name.includes('.light.'))
  .map(name => [name,read(new URL(name,directory))]));
const catalogOf = tiers => Object.assign({}, ...Object.values(tiers));
const projects = process.env.ATELIER_TEST_ROOT ?? tmpdir();
mkdirSync(projects,{recursive:true});

for (const [component, platform, path, members, tier, count] of [
  ['Alert','desktop','overlays.shared.alert',['permission','question'],3,7],
  ['FlowNavigation','mobile','patterns.mobile.flowNavigation',['overline','tonal'],4,1],
]) {
  const request = {component,platform,mode:'dark'};
  const [group,area,name] = path.split('.');
  test(component+' is discoverable in a fresh job with every named member and control', () => {
    const catalog = catalogOf(tiersOf());
    for (const member of members) {
      const record = discoverSharedRecipe(catalog,{...request,member});
      assert.equal(record.path,path);
      assert.equal(record.controls.length,count);
      assert.ok(record.controls.every(row => row.states.includes('pressed') && row.states.includes('disabled')));
      assert.ok(record.pending.length);
    }
    assert.throws(() => discoverSharedRecipe(catalog,{...request,member:'missing'}));
    assert.throws(() => discoverSharedRecipe(catalog,{...request,mode:'light'}));
    const entry = catalog[group][area][name];
    const record = entry.$extensions['app.caelos'];
    if (component === 'Alert') {
      assert.equal(record.members.question.glow,true);
      record.members.question.glow = false;
      assert.throws(() => discoverSharedRecipe(catalog,request),/misrouted/);
      record.members.question.glow = true;
    }
    delete record.members[members[0]];
    assert.throws(() => discoverSharedRecipe(catalog,request));
    delete catalog[group][area][name];
    assert.throws(() => discoverSharedRecipe(catalog,request), /missing/);
  });

  test(component+' rejects missing behavior, states, slots or host bindings', () => {
    for (const field of ['behavior','states','slots','routing']) {
      const catalog = catalogOf(tiersOf());
      const record = catalog[group][area][name].$extensions['app.caelos'];
      if (field === 'behavior') {
        if (component === 'Alert') delete record.behavior.permission.shortcut;
        else delete record.behavior.disabledLabel;
      } else if (field === 'routing') record.implementation.entry = 'other';
      else record[field].pop();
      assert.throws(() => discoverSharedRecipe(catalog,request), /misrouted/);
    }
  });

  test(component+' permits release of an entirely promoted fixture in a new project', async () => {
    // Temporary unit fixture only. Never write these statuses back to the catalog.
    const tiers = tiersOf(), catalog = catalogOf(tiers);
    for (const key of discoverSharedRecipe(catalog,request).pending) {
      const leaf = key.split('.').reduce((value,k) => value[k],catalog);
      leaf.$extensions ??= {};
      Object.assign(leaf.$extensions['app.caelos'] ??= {},{lifecycle:'promoted',status:'canon'});
    }
    if (component === 'Alert') {
      const blocked = discoverSharedRecipe(catalog,request);
      const deny = blocked.controls.find(row => row.press === 'dangerText');
      assert.deepEqual(blocked.pending,['controls.shared.button.press.dangerText']);
      assert.deepEqual(deny.masterPalette,{role:'danger-text',resolved:false});
      // A synthetic master record only in this fixture. Product approval
      // of the installed dark ink is not a master palette promotion.
      const meta = {lifecycle:'promoted',status:'canon',platform};
      catalog.base.color['danger-text'] = {$type:'color',$value:{colorSpace:'srgb',components:[0,0,0]},
        $extensions:{'app.caelos':{...meta,paletteRole:'danger-text'}}};
      catalog.sys.color['danger-text'] = {$type:'color',$value:'{base.color.danger-text}',
        $extensions:{'app.caelos':meta}};
      assert.equal(discoverSharedRecipe(catalog,request).controls.find(row =>
        row.press === 'dangerText').masterPalette.resolved,true);
    }
    const candidate = discoverSharedRecipe(catalog,request);
    assert.deepEqual(candidate.pending,[]);
    const unknown = unknownSharedPlatforms(catalog,candidate);
    assert.ok(unknown.length);
    assert.ok(!unknown.includes('primitives.shared.surface.shadow.elevated'));
    // Scope only this in-memory fixture. Leave one otherwise approved
    // dependency without a declared platform and prove it prevents release.
    const missing = unknown.pop();
    const declare = key => {
      const leaf = key.split('.').reduce((value,k) => value[k],catalog);
      leaf.$extensions ??= {};
      Object.assign(leaf.$extensions['app.caelos'] ??= {},{platform,lifecycle:'promoted',status:'canon'});
    };
    unknown.forEach(declare);
    const incomplete = discoverSharedRecipe(catalog,request);
    assert.deepEqual(unknownSharedPlatforms(catalog,incomplete),[missing]);
    assert.throws(() => sharedLibrary({recipe:incomplete,platform,catalog,revision:hash(tiers),
      dependency:hash(candidate.commit),promoted:true}), /unknown platform/);
    const unscopedRoot = mkdtempSync(join(projects,'missing-scope-'));
    const unscoped = () => palette({root:unscopedRoot,project:'unit',
      dependency:()=>hash(candidate.commit),
      install:({revision,library}) => ({revision,library,installed:hash('unit'),visual:hash('unit'),
        behavior:hash('unit'),accessibility:hash('unit'),compatibility:hash('unit')})});
    const written = await unscoped().initializeShared(tiers,request);
    const resumed = unscoped().discover();
    assert.deepEqual(written.releaseBlockers,{pending:[],unknownPlatforms:[missing]});
    assert.deepEqual(resumed.releaseBlockers,written.releaseBlockers);
    assert.equal(resumed.released,null);
    declare(missing);
    const approved = discoverSharedRecipe(catalog,request);
    assert.deepEqual(unknownSharedPlatforms(catalog,approved),[]);
    assert.deepEqual(approved.pending,[]);
    const root = mkdtempSync(join(projects,'approved-unit-'));
    const fresh = () => palette({root,project:'unit',dependency:()=>hash(approved.commit),
      install:({revision,library}) => ({revision,library,installed:hash('unit'),visual:hash('unit'),
        behavior:hash('unit'),accessibility:hash('unit'),compatibility:hash('unit')})});
    await fresh().initializeShared(tiers,request);
    const {verified,released} = fresh().discover();
    assert.equal(verified.promoted,true);
    assert.deepEqual(released,verified);
    assert.deepEqual(released.recipe,approved);
  });

  test(component+' rejects removed recipes, detached legacy payloads and unauthorized promotion', () => {
    const tiers = tiersOf(), catalog = catalogOf(tiers);
    const recipe = discoverSharedRecipe(catalog,request);
    const generate = (data, promoted = false) => sharedLibrary({
      recipe:data,platform,catalog,revision:hash(tiers),dependency:hash(recipe.commit),promoted,
    });
    assert.throws(() => generate(recipe,true), /unapproved/);
    const {path:ignored,...detached} = recipe;
    const legacy = {name:recipe.name,entry:recipe.entry,version:recipe.version,selector:recipe.selector,
      component,platform,input:'primitives.mobile.flow.selected',purpose:'navigation selected foreground'};
    for (const data of [detached,legacy]) {
      assert.throws(() => generate(data), /detached/);
      assert.throws(() => generate(data,true), /detached/);
    }
    assert.throws(() => generate({...recipe,pending:[]}), /stale/);
    delete catalog[group][area][name];
    assert.throws(() => generate(recipe), /missing/);
    assert.throws(() => generate(legacy,true), /detached/);
  });

  test(component+' writes the entire draft and rediscovers the exact project in a new Engine instance', async () => {
    const tiers = tiersOf(), original = hash(tiers), catalog = catalogOf(tiers);
    const extension = catalog[group][area][name].$extensions;
    const recipe = structuredClone(extension['app.caelos']);
    delete extension['app.caelos'];
    const draft = {need:component,entry:path,tier,case:'complete-existing',recipe};
    const root = mkdtempSync(join(projects,'shared-'));
    // This test covers the persistent journal. Browser and package tests own
    // installation evidence. The stub never releases a draft.
    const fresh = () => palette({root,project:'reference',dependency:()=>hash(recipe.implementation.commit),
      install:({revision,library}) => ({revision,library,installed:hash('unit'),visual:hash('unit'),
        behavior:hash('unit'),accessibility:hash('unit'),compatibility:hash('unit')})});
    assert.throws(() => fresh().integrateShared(tiers,draft,'wrong-job'),/draftedBy/);
    assert.throws(() => fresh().integrateShared(tiers,{...draft,recipe:{...recipe,members:{}}},recipe.draftedBy));
    assert.deepEqual(readdirSync(root),[]);
    await fresh().integrateShared(tiers,draft,recipe.draftedBy);
    const {verified,folder,released} = fresh().discover();
    assert.equal(verified.revision,original);
    assert.equal(released,null);
    assert.deepEqual(read(join(folder,'recipe.json')),verified.recipe);
    assert.deepEqual(verified.recipe.members,recipe.members);
    assert.equal(verified.recipe.controls.length,count);
    assert.ok(!extension['app.caelos']);
  });
}

test('legacy single-input repair remains a project preview only', async () => {
  const recipe = {name:'@nova-caelum/ui',entry:'mobile',component:'FlowNavigation',platform:'mobile',
    selector:'.nc-flow',version:'0.1.0-react19.0',input:'primitives.mobile.flow.selected',
    purpose:'navigation selected foreground'};
  const tiers = {'01-primitives.tokens.json':{primitives:{mobile:{flow:{}}}}};
  const root = mkdtempSync(join(projects,'legacy-'));
  const fresh = () => palette({root,project:'unit',dependency:()=>hash('pin'),
    install:({revision,library}) => ({revision,library,installed:hash('unit'),visual:hash('unit'),
      behavior:hash('unit'),accessibility:hash('unit'),compatibility:hash('unit')})});
  await fresh().initialize(tiers,recipe);
  assert.equal(fresh().discover().released,null);
  assert.throws(() => sharedLibrary({recipe,platform:'mobile',catalog:catalogOf(tiers),
    revision:hash(tiers),dependency:hash('pin'),promoted:true}),/detached/);
});

test('Alert keeps Deny and both enabled pager presses on their shared owners', () => {
  const request = {component:'Alert',platform:'desktop',mode:'dark'};
  const binding = row => row.$extensions['app.caelos'];
  const current = discoverSharedRecipe(catalogOf(tiersOf()),request);
  const slots = Object.fromEntries(current.controls.filter(row => row.press)
    .map(row => [row.slot.split('.').at(-1),row.press]));
  assert.deepEqual(slots,{deny:'dangerText',previous:'pager',next:'pager'});
  for (const mutate of [
    ({deny}) => delete deny.press,
    ({deny}) => { deny.danger = false; },
    ({pager}) => delete pager.previous.iconOnly,
    ({pager}) => { pager.next.press = 'dangerText'; },
    ({pager}) => delete pager.previous.press,
    ({press}) => delete press.dangerText,
    ({press}) => delete press.pager,
    ({danger}) => { danger.source = '--sys-sem-danger'; },
    ({danger}) => { danger.decoration = 'none'; },
    ({danger}) => delete danger.glowOpacity,
    ({arrow}) => { arrow.ink = '{sys.color.danger}'; },
    ({arrow}) => delete arrow.glow,
    ({arrow}) => delete arrow.shadow,
    ({behavior}) => delete behavior.held.disabled,
    ({behavior}) => behavior.held.inputs.pop(),
  ]) {
    const catalog = catalogOf(tiersOf());
    const {behavior,contents} = binding(catalog.overlays.shared.alert);
    const press = catalog.controls.shared.button.press;
    mutate({deny:contents.permission.actions.deny,pager:contents.question.pager,press,behavior,
      danger:binding(press.dangerText).held,arrow:binding(press.pager).held});
    assert.throws(() => discoverSharedRecipe(catalog,request), /held treatment|control binding|misrouted/);
  }
});
