// What the engine writes from a recipe card. The contract is CardOutput_Contract_ChiefPM_2026-12-25;
// how a card is read is recipes/README.md.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { cardAudit } from '../atelier-engine/lib/card-audit.mjs';
import { writeCard } from '../atelier-engine/lib/card-writer.mjs';
import { loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import { scanText } from '../scripts/check-palette.mjs';
import {
  accepting, audit, cardNamed, catalog, cssOf, diagnostics, exampleJsx, folder, html, NOTICE_LINE, permissionWithDeny, recipes, root,
  tokens, write, writeAll,
} from './helpers/written-cards.mjs';
import { formatFindings } from './helpers/format-findings.mjs';
import { FIELD, withCards } from './helpers/new-card.mjs';

const PLATFORMS = ['desktop', 'mobile'];
const every = Object.fromEntries(PLATFORMS.map((platform) => [platform, writeAll(platform)]));
const file = (platform, name) => every[platform].files[folder(platform) + name];
const result = (platform, name) => every[platform].results.find((item) => item.name === name);
// A copy of a card with one change, and what the writer says about it.
const changed = (short, change, options = {}) => {
  const card = structuredClone(cardNamed(short));
  change(card);
  return writeCard(card, { recipes: options.from ?? recipes, platform: options.platform ?? 'desktop', audit: options.by ?? accepting() });
};
// The rule blocks of a style sheet: the conditions around it, the selector and its lines.
function blocks(css) {
  const out = [];
  const read = (text, around) => {
    let index = 0;
    while (index < text.length) {
      const open = text.indexOf('{', index);
      if (open < 0) return;
      const head = text.slice(index, open).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      let close = open + 1;
      for (let depth = 1; depth; close += 1) { if (text[close] === '{') depth += 1; if (text[close] === '}') depth -= 1; }
      const body = text.slice(open + 1, close - 1);
      if (head.startsWith('@')) read(body, [...around, head]);
      else out.push({ around, selector: head, lines: Object.fromEntries(body.split(';\n').map((line) => line.trim()).filter(Boolean).map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim().replace(/;$/, '')])) });
      index = close;
    }
  };
  read(css, []);
  return out;
}

test('a card comes back in the shape of the engine seam', () => {
  const button = write('button');
  assert.deepEqual(Object.keys(button).sort(), ['files', 'manifest', 'name', 'status']);
  assert.equal(button.name, 'Button');
  assert.equal(button.status, 'clean');
  assert.deepEqual(Object.keys(button.files).sort(), ['Button.css', 'Button.tsx']);
  const refused = write('button', { by: { ...accepting(), sentence: () => ['no'] } });
  assert.deepEqual(Object.keys(refused).sort(), ['name', 'reasons', 'status']);
});

test('every card comes out: a shared card for each platform, another card for its own', () => {
  for (const platform of PLATFORMS) for (const item of every[platform].results) assert.deepEqual(item.reasons ?? [], [], `${platform} ${item.name}`);
  // The names that show the rule. The engine lands more cards.
  const shared = ['Button', 'ButtonMenuRow', 'Icon'];
  const own = { desktop: ['AlertPermission', 'AlertQuestion', 'ButtonAnswer'], mobile: ['FlowItemMenu'] };
  for (const platform of PLATFORMS) {
    const names = every[platform].results.map(({ name }) => name);
    assert.deepEqual([...shared, ...own.desktop, ...own.mobile].filter((name) => names.includes(name)), [...shared, ...own[platform]]);
  }
  assert.deepEqual(new Set(PLATFORMS.flatMap((platform) => every[platform].results.map(({ card }) => card.id))), new Set(recipes.cards.keys()));
});

test('a card is not written for a platform it does not serve', () => {
  const wrong = write('button-answer', { platform: 'mobile' });
  assert.equal(wrong.status, 'refused');
  assert.match(wrong.reasons.join('\n'), /is a desktop card, not a mobile one/);
});

// ---------------------------------------------------------------- the styles

test('every line of a part weighs one class, and the holding card weighs two', () => {
  for (const platform of PLATFORMS) {
    for (const { selector } of blocks(cssOf(every[platform].files))) {
      for (const one of selector.split(/,\s*(?![^()]*\))/)) {
        let bare = one;
        for (let before; before !== bare;) { before = bare; bare = bare.replace(/:where\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, ''); }
        bare = bare.replace(/::(before|placeholder)$/, '');
        const classes = bare.match(/\.[\w-]+/g) ?? [];
        assert.doesNotMatch(bare, /\[|:/, `a condition outside :where() in ${one}`);
        assert.ok(classes.length === 1 || (classes.length === 2 && classes[0] === classes[1]), one);
        assert.ok(classes[0].startsWith(`.caelos-${platform}-`), one);
      }
    }
  }
});

test('values stay live: a link is a variable, and a number gets its unit in calc()', () => {
  const css = file('desktop', 'Button.css');
  assert.match(css, /color-mix\(in srgb, var\(--primitives-shared-surface-button-default\) calc\(var\(--primitives-shared-surface-button-rest-mix\) \* 100%\)/);
  assert.match(css, /linear-gradient\(calc\(var\(--primitives-shared-cloud-angle\) \* 1deg\)/);
  assert.match(css, /letter-spacing: calc\(var\(--base-type-tracking-ui\) \* 1em\)/);
  assert.match(css, /calc\(var\(--primitives-shared-glass-tint\) \* var\(--primitives-shared-glass-falloff-strength\) \* 100%\)/);
  for (const platform of PLATFORMS) assert.doesNotMatch(cssOf(every[platform].files), /\{[\w.-]+\}|undefined|\[object/);
  assert.doesNotMatch(cssOf(every.desktop.files), /#[\da-f]{3,8}\b/i);
});

test('a link to a shadow is the whole shadow, the same text that the design system publishes', () => {
  const published = JSON.parse(readFileSync(path.join(root, 'generated/surface-elevation.json'), 'utf8')).find(({ layer }) => layer === 'elevated');
  assert.ok(file('desktop', 'AlertQuestion.css').includes(`box-shadow: ${published.value}`));
});

test('the phone file has no hover, and the manifest lists what was left out', () => {
  for (const [name, text] of Object.entries(every.mobile.files)) if (name.endsWith('.css')) assert.doesNotMatch(text, /:hover|"hover"/, name);
  assert.match(cssOf(every.desktop.files), /:hover/);
  assert.deepEqual(result('mobile', 'Button').manifest.leftOut, ['states tonal hover', 'states primary hover', 'states text hover', 'states danger hover']);
  assert.deepEqual(result('desktop', 'Button').manifest.leftOut, []);
});

test('a value that only hover uses is not used on the phone', () => {
  const only = (card) => { card.fixed.states.text.hover = { layerStyle: 'primitives.shared.layerStyles.hover-only' }; };
  const lib = new Map(recipes.lib).set('primitives.shared.layerStyles.hover-only', { look: { color: '{sys.color.golden-sand}' } });
  const from = { ...recipes, lib };
  assert.ok(changed('button', only, { from }).manifest.values.includes('sys.color.golden-sand'));
  assert.ok(!changed('button', only, { from, platform: 'mobile' }).manifest.values.includes('sys.color.golden-sand'));
});

test('a rule on hover is left out of a phone card too', () => {
  const rule = (card) => { card.fixed.rules.push({ id: 'lift', when: { state: 'hover' }, root: { 'margin-top': '{base.space.px-8}' } }); };
  assert.match(changed('button-menu-row', rule).files['ButtonMenuRow.css'], /margin-top: var\(--base-space-px-8\)/);
  const phone = changed('button-menu-row', rule, { platform: 'mobile' });
  assert.doesNotMatch(phone.files['ButtonMenuRow.css'], /margin-top: var\(--base-space-px-8\)/);
  assert.ok(phone.manifest.leftOut.includes('rule lift'));
});

test('the glass says what to do when it cannot blur, and when a person asks for less see-through', () => {
  for (const [platform, name] of [['desktop', 'Button'], ['mobile', 'Button'], ['desktop', 'AlertQuestion'], ['mobile', 'FlowItemMenu']]) {
    const found = blocks(file(platform, `${name}.css`));
    for (const around of ['@supports not (backdrop-filter: none)', '@media (prefers-reduced-transparency: reduce)']) {
      const solid = found.filter((block) => block.around.includes(around));
      assert.equal(solid.length, 1, `${platform} ${name} ${around}`);
      assert.deepEqual(solid[0].lines, { 'background-color': 'var(--primitives-shared-glass-body)', 'background-image': 'none', 'backdrop-filter': 'none' });
    }
  }
});

test('glass that nobody measures is fully blurred', () => {
  const css = file('desktop', 'Button.css');
  assert.match(css, /blur\(calc\(var\(--primitives-shared-glass-blur\) \* var\(--host-overlap, var\(--primitives-shared-glass-overlap-covered\)\)\)\)/);
  assert.doesNotMatch(css, /overlap-clear/);
});

test('the glass over a box: the box stays, the glass paints it, and the part keeps its own shadow', () => {
  const [main] = blocks(file('desktop', 'AlertQuestion.css')).filter(({ selector, lines }) => selector === '.caelos-desktop-alert-question' && lines['backdrop-filter'] && lines.border);
  assert.match(main.lines.border, /^var\(--overlays-shared-alert-edge-width\) solid/);
  assert.match(main.lines['background-color'], /--primitives-shared-glass-body/);
  const rows = blocks(file('desktop', 'AlertQuestion.css'));
  const solid = rows.findIndex(({ around }) => around[0]?.startsWith('@supports'));
  const shadow = rows.findIndex(({ selector, lines }) => selector === '.caelos-desktop-alert-question' && lines['box-shadow']?.includes('elevated-wide'));
  assert.ok(solid < shadow, 'the lines on the part come after both looks');
});

test('nothing of a losing look stays, the layer behind the words too', () => {
  const rows = blocks(file('desktop', 'ButtonMenuRow.css')).filter(({ selector }) => selector.endsWith('::before'));
  const at = (state) => rows.findIndex(({ selector }) => selector.includes(state));
  assert.equal(rows[at('data-state="hover"')].lines.content, '""');
  assert.deepEqual(rows[at('data-state="pressed"')].lines, { content: 'none' });
  assert.deepEqual(rows[at('data-confirming')].lines, { content: 'none' });
  assert.ok(at('data-state="hover"') < at('data-state="pressed"') && at('data-state="pressed"') < at('data-confirming'));
  // The look without the layer also gives back what the layer needed on the row.
  const pressed = blocks(file('desktop', 'ButtonMenuRow.css')).find(({ selector, lines }) => selector.includes('pressed') && lines.color);
  assert.equal(pressed.lines.isolation, 'unset');
});

test('a look that does not name the edge gives back the edge of the part, not a visible one', () => {
  const danger = blocks(file('desktop', 'Button.css')).filter(({ selector }) => selector.includes(':where([data-danger])'));
  assert.equal(danger.length, 6);
  for (const { lines } of danger) {
    if (lines['border-color']) assert.match(lines['border-color'], /--sys-color-danger/);
    else assert.equal(lines.border, 'var(--base-border-px-1) solid transparent');
  }
  assert.equal(danger.filter(({ lines }) => lines['border-color']).length, 2);
});

// The cursor lines of a sheet, in order: [the selector, the value].
const cursors = (css) => blocks(css).filter(({ lines }) => lines.cursor).map(({ selector, lines }) => [selector, lines.cursor]);

test('the cursor on anything you can press', () => {
  // The two words that the writer uses are the ones in this sentence.
  assert.equal(recipes.defaults.behavior.cursor, 'pointer on anything you can press, not-allowed when it is disabled, auto everywhere else');
  const button = (className) => [[className, 'pointer'], [`${className}:where(:disabled)`, 'not-allowed']];
  const own = { Button: 'button', ButtonAnswer: 'button-answer', ButtonMenuRow: 'button-menu-row' };
  // You type in a text field: auto gives it the text cursor of the browser.
  const field = [['.caelos-desktop-input__input', 'auto'], ['.caelos-desktop-input__input:where(:disabled)', 'not-allowed']];
  for (const platform of PLATFORMS) {
    for (const { name, files } of every[platform].results) {
      const expected = own[name] ? button(`.caelos-${platform}-${own[name]}`) : name === 'Input' ? field : [];
      assert.deepEqual(cursors(files[`${name}.css`]), expected, `${platform} ${name}`);
    }
  }
  // A part that is a button of its own.
  const part = changed('alert-permission', (card) => { card.fixed.accessibility.header = { role: 'button' }; });
  assert.deepEqual(cursors(part.files['AlertPermission.css']), button('.caelos-desktop-alert-permission__header'));
  // What the card says wins, and a state that does not say it gets the usual one back.
  const said = (change) => cursors(changed('button-answer', change).files['ButtonAnswer.css']).slice(2);
  assert.deepEqual(said((card) => { card.fixed.anatomy.root.cursor = 'help'; }), [['.caelos-desktop-button-answer', 'help']]);
  const inHover = said((card) => { card.fixed.states.hover.cursor = 'help'; });
  const at = (state) => inHover.find(([selector]) => selector.includes(state))[1];
  assert.deepEqual([at('data-state="hover"'), at('data-state="pressed"'), at(':where(:disabled)')], ['help', 'pointer', 'not-allowed']);
});

test('the size of the space gives the card one outer element, and only then', () => {
  const css = file('desktop', 'AlertPermission.css');
  assert.match(css, /container-type: inline-size/);
  const narrow = blocks(css).filter(({ around }) => around[0]?.startsWith('@container') && around[0].endsWith('(max-width: 384px)'));
  const lines = Object.fromEntries(narrow.map((block) => [block.selector, block.lines]));
  assert.deepEqual(Object.entries(lines['.caelos-desktop-alert-permission__body']), [['padding-left', 'var(--base-space-px-0)']]);
  assert.deepEqual(lines['.caelos-desktop-alert-permission__allow.caelos-desktop-alert-permission__allow'], { 'justify-self': 'stretch' });
  assert.deepEqual(lines['.caelos-desktop-alert-permission__allow.caelos-desktop-alert-permission__allow :where(.caelos-desktop-button__keyboard-shortcut)'], { display: 'none' });
  assert.doesNotMatch(file('desktop', 'Button.css'), /container-type/);
});

test('a link to the size of the space becomes its number, because CSS reads no variable there', () => {
  const narrow = (max) => (card) => { card.fixed.rules.find(({ id }) => id === 'narrow').when.container.max = max; };
  const built = changed('alert-permission', narrow('{base.size.px-240}'));
  assert.equal(built.status, 'clean');
  assert.match(built.files['AlertPermission.css'], /^@container caelos-desktop-alert-permission \(max-width: 240px\) \{$/m);
  // The value counts as one that the card uses, so a sign-off and the audit see it.
  assert.ok(built.manifest.values.includes('base.size.px-240'));
  assert.match(changed('alert-permission', narrow('{overlays.shared.alert.icon-size}')).files['AlertPermission.css'], /\(max-width: 16px\)/);
  for (const wrong of ['{base.type.weight.semibold}', '{base.size.px-1000}']) {
    assert.match(changed('alert-permission', narrow(wrong)).reasons.join('\n'), /rule narrow: \{base\.[\w.-]+\} is not one size in the catalog/);
  }
});

// ---------------------------------------------------------------- the components

test('the written files compile under strict, with the index', () => {
  for (const platform of PLATFORMS) assert.deepEqual(diagnostics(every[platform].files), [], platform);
});

test('wrong use does not compile', () => {
  const uses = {
    '<Button label="Go" />': true,
    '<Button label="Go" icon="Plus" keyboardShortcut={["Command"]} onClick={() => {}} data-state="hover" aria-expanded />': true,
    '<Button label="Go" icon={{ glyph: "Plus", size: "compact" }} ref={(node: HTMLButtonElement | null) => {}} />': true,
    '<Icon glyph="Plus" size="comfortable" />': true,
    '<Button />': /label/,
    '<Button label={4} />': /label|number/,
    '<Button label={<b>Go</b>} />': /string/,
    '<Button label="Go" className="mine" />': /className|undefined/,
    '<Button label="Go" style={{ color: "red" }} />': /undefined/,
    '<Button label="Go">Go</Button>': /children|undefined/,
    '<Button label="Go" icon="Nothing" />': /Nothing/,
    '<Button label="Go" keyboardShortcut="Command" />': /string/,
    '<Button label="Go" variant="loud" />': /loud/,
    '<Button label="Go" held="mine" />': /held/,
    '<Icon glyph="Nothing" />': /Nothing/,
    '<Icon />': /glyph/,
    '<AlertQuestion question={[{ title: "Which?" }]} />': /answer/,
    '<ButtonMenuRow label="Rename" />': /icon/,
  };
  const entries = Object.entries(uses);
  const files = { ...every.desktop.files };
  entries.forEach(([use], index) => {
    files[`/use/${index}.tsx`] = `import { AlertQuestion, Button, ButtonMenuRow, Icon } from '../generated/components/desktop';\nvoid [AlertQuestion, Button, ButtonMenuRow, Icon];\nexport const use = ${use};\n`;
  });
  const found = diagnostics(files);
  entries.forEach(([use, expected], index) => {
    const own = found.filter((message) => message.startsWith(`/use/${index}.tsx:`));
    if (expected === true) assert.deepEqual(own, [], use);
    else { assert.ok(own.length, `${use} compiles`); assert.match(own.join('\n'), expected); }
  });
});

test('a card that needs a setting from the app does not compile without it', () => {
  const row = 'group={[{ row: [{ icon: "Pencil", label: "Rename", onClick: () => {} }] }]}';
  const files = (use) => ({ ...every.mobile.files, '/use.tsx': `import { FlowItemMenu } from './generated/components/mobile';\nexport const use = ${use};\n` });
  assert.deepEqual(diagnostics(files(`<FlowItemMenu aria-label="Chat" host="compact" ${row} />`)), []);
  assert.match(diagnostics(files(`<FlowItemMenu aria-label="Chat" ${row} />`)).join('\n'), /host/);
  assert.match(diagnostics(files(`<FlowItemMenu aria-label="Chat" host="huge" ${row} />`)).join('\n'), /huge/);
  assert.match(diagnostics(files(`<FlowItemMenu host="compact" ${row} />`)).join('\n'), /aria-label/);
});

test('the example of every card draws', async () => {
  for (const platform of PLATFORMS) {
    for (const item of every[platform].results) {
      for (const example of Object.keys(item.card.examples)) {
        const drawn = await html(every[platform].files, platform, exampleJsx(item, { example }));
        assert.match(drawn, new RegExp(`class="caelos-${platform}-`), `${platform} ${item.name}`);
        assert.doesNotMatch(drawn, /undefined|\[object|NaN/);
      }
    }
  }
});

test('a Button: the element, its words, its keys, and only what is there', async () => {
  const draw = (jsx) => html(every.desktop.files, 'desktop', jsx);
  const allow = await draw(exampleJsx(result('desktop', 'Button')));
  assert.match(allow, /^<button [^>]*type="button"/);
  assert.match(allow, /aria-label="Allow"/);
  assert.match(allow, /data-variant="primary"/);
  assert.match(allow, /data-size="md"/);
  assert.doesNotMatch(allow, /data-danger|data-success|disabled/);
  assert.equal(allow.match(/<svg/g).length, 2);
  const plain = await draw('<C.Button label="Go" />');
  assert.match(plain, /data-variant="tonal"/);
  assert.match(plain, /data-size="lg"/);
  assert.doesNotMatch(plain, /keyboard-shortcut|<svg/, 'an empty slot, and a part that holds only empty slots, are not there');
  assert.match(await draw('<C.Button label="Go" icon="Plus" />'), /caelos-desktop-button__icon/);
  const done = await draw('<C.Button label="Go" success disabled />');
  assert.match(done, /aria-label="✓ Success"/);
  assert.match(done, />✓ Success</);
  assert.match(done, /data-success/);
  assert.match(done, / disabled=""/);
  const more = await draw('<C.Button label="Go" id="here" title="Now" data-state="hover" isLabelHidden />');
  assert.match(more, /id="here"/);
  assert.match(more, /title="Now"/);
  assert.match(more, /data-state="hover"/);
  assert.match(more, /data-is-label-hidden/);
});

// ---------------------------------------------------------------- a text field

const withField = withCards([FIELD]);
const fields = writeAll('desktop', { from: withField });
const fieldWith = (change) => {
  const card = structuredClone(withField.cards.get('controls.shared.one-line'));
  change(card);
  return writeCard(card, { recipes: withField, platform: 'desktop', audit: accepting() });
};

test('a text field: the element that people type in, and the words around it', async () => {
  const draw = (jsx) => html(fields.files, 'desktop', jsx);
  const whole = await draw('<C.OneLine label="Name" placeholder="Your name" description="As on your passport" />');
  assert.equal(whole.match(/<input/g)?.length, 1);
  const input = /<input [^>]*>/.exec(whole)[0];
  assert.match(input, /type="text"/);
  assert.match(input, /placeholder="Your name"/);
  assert.doesNotMatch(input, /role=|disabled/, 'the element says by itself that it is a text field');
  assert.doesNotMatch(whole, />Your name</, 'the placeholder is not a part of its own');
  const id = / id="([^"]+)"/.exec(input)[1];
  const label = new RegExp(`<label id="([^"]+)" for="${id}"[^>]*>Name</label>`).exec(whole);
  assert.ok(label, whole);
  assert.match(input, new RegExp(`aria-labelledby="${label[1]}"`));
  const description = / aria-describedby="([^"]+)"/.exec(input)[1];
  assert.match(whole, new RegExp(`<div id="${description}"[^>]*>As on your passport<`));
  const bare = await draw('<C.OneLine label="Name" />');
  assert.doesNotMatch(bare, /placeholder=|aria-describedby|passport/, 'an empty slot is not there');
});

test('a text field: the attributes of the app go to the field, and `hidden` hides all of it', async () => {
  const drawn = await html(fields.files, 'desktop', '<C.OneLine label="Name" id="mine" name="who" maxLength={9} defaultValue="Ada" data-state="hover" hidden disabled />');
  const [outer, input] = [/^<div [^>]*>/.exec(drawn)[0], /<input [^>]*>/.exec(drawn)[0]];
  for (const own of ['id="mine"', 'name="who"', 'maxLength="9"', 'value="Ada"', 'data-state="hover"', 'disabled=""']) {
    assert.ok(input.includes(own), `${own} in ${input}`);
    assert.ok(!outer.includes(own), `${own} in ${outer}`);
  }
  assert.match(outer, / hidden=""/);
  assert.match(drawn, /<label [^>]*for="mine"/, 'the label follows an id of the app');
});

test('a text field: right use compiles, wrong use does not', () => {
  const uses = {
    '<OneLine label="Name" placeholder="Yours" value="Ada" onChange={(event) => event.target.value} ref={(node: HTMLInputElement | null) => {}} />': true,
    '<OneLine />': /label/,
    '<OneLine label="Name" type="password" />': /type|undefined/,
    '<OneLine label="Name" className="mine" />': /className|undefined/,
    '<OneLine label="Name">Ada</OneLine>': /children|undefined/,
  };
  const files = { ...fields.files };
  Object.keys(uses).forEach((use, index) => { files[`/use/${index}.tsx`] = `import { OneLine } from '../generated/components/desktop';\nexport const use = ${use};\n`; });
  const found = diagnostics(files);
  Object.entries(uses).forEach(([use, expected], index) => {
    const own = found.filter((message) => message.startsWith(`/use/${index}.tsx:`));
    if (expected === true) assert.deepEqual(own, [], use);
    else assert.match(own.join('\n'), expected, use);
  });
  assert.deepEqual(found.filter((message) => !message.startsWith('/use/')), []);
});

test('a text field: its states are the states of the field, and every line still weighs one class', () => {
  const css = fields.files[`${folder('desktop')}OneLine.css`];
  const [name, field] = ['.caelos-desktop-one-line', '.caelos-desktop-one-line__input'];
  const body = blocks(css).filter(({ selector }) => selector.endsWith(' .caelos-desktop-one-line__body')).map(({ selector }) => selector);
  assert.deepEqual(body, [
    `:where(${name}:has(${field}:hover, ${field}[data-state="hover"]):not(:has(${field}:disabled))) ${name}__body`,
    `:where(${name}:has(${field}:focus-visible, ${field}[data-state="focus"])) ${name}__body`,
    `:where(${name}:has(${field}:disabled)) ${name}__body`,
  ]);
  assert.ok(blocks(css).some(({ selector, lines }) => selector === `${field}::placeholder` && lines.color));
  assert.doesNotMatch(css, /__placeholder/);
  assert.deepEqual(cursors(css), [[field, 'auto'], [`${field}:where(:disabled)`, 'not-allowed']]);
});

test('refused: a text field that is the whole card, that holds more than its placeholder, or that is there twice', () => {
  const only = (change) => { const { status, reasons } = fieldWith(change); assert.equal(status, 'refused'); return reasons.join('\n'); };
  assert.match(only(({ fixed }) => { fixed.accessibility = { role: 'textbox' }; }), /root: a text field is a part inside the card/);
  assert.match(only(({ fixed }) => { fixed.anatomy.input.contains.push('icon'); fixed.anatomy.icon = {}; }), /input: a text field holds only its placeholder/);
  assert.match(only(({ fixed }) => { fixed.accessibility.description = { role: 'textbox' }; }), /input and description: a card has one text field/);
});

test('an icon uses the 24px drawing when it is comfortable, and the 20px drawing in every other size', async () => {
  const draw = (jsx) => html(every.desktop.files, 'desktop', jsx);
  assert.match(await draw('<C.Icon glyph="Plus" />'), /^<svg aria-hidden="true" viewBox="[\d.]+ [\d.]+ 20 20"/);
  assert.match(await draw('<C.Icon glyph="Plus" size="compact" />'), /viewBox="[\d.]+ [\d.]+ 20 20"/);
  assert.match(await draw('<C.Icon glyph="Plus" size="comfortable" />'), /viewBox="[\d.]+ [\d.]+ 24 24"/);
  // A filled drawing states no line of its own, so it gets none from the card.
  assert.match(await draw('<C.Icon glyph="GitHub" />'), /<g stroke="none">/);
});

// The icon list with one more glyph, which has no drawing.
const NONE = 'NoDrawing';
const undrawn = (by = accepting()) => ({ ...by, drawings: (list) => new Map(by.drawings(list)).set(NONE, { missing: `assets/icons/default/${NONE}.svg` }) });

test('a glyph in the icon list with no drawing is not in the type, and the manifest says so', () => {
  const { manifest, files } = write('icon', { by: undrawn() });
  assert.deepEqual(manifest.glyphsLeftOut.map(({ glyph }) => glyph), [NONE]);
  assert.match(manifest.glyphsLeftOut[0].reason, /no drawing/);
  assert.ok(!files['Icon.tsx'].includes(NONE));
});

test('every glyph in the real icon list has a drawing, also the one that only its source names', () => {
  for (const platform of PLATFORMS) assert.deepEqual(result(platform, 'Icon').manifest.glyphsLeftOut, [], platform);
  const [, drawing] = [...audit.drawings('primitives.shared.icon.glossary')].find(([glyph]) => glyph === 'QwenCloud');
  const path24 = readFileSync(path.join(root, 'assets/brands/qwencloud.svg'), 'utf8').match(/ d="([^"]+)"/)[1];
  for (const profile of ['default', 'comfortable']) assert.ok(drawing.profiles[profile].lines.includes(path24), profile);
});

test('the question list: one copy each, the card counts, and the arrows stop at the ends', async () => {
  const drawn = await html(every.desktop.files, 'desktop', exampleJsx(result('desktop', 'AlertQuestion')));
  assert.match(drawn, />Question 1 of 2</);
  assert.match(drawn, />Question 2 of 2</);
  const [first, second] = drawn.split('class="caelos-desktop-alert-question__question"').slice(1);
  const off = (text, label) => new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(text)[0].includes('disabled=""');
  assert.deepEqual([off(first, 'Previous question'), off(first, 'Next question')], [true, false]);
  assert.deepEqual([off(second, 'Previous question'), off(second, 'Next question')], [false, true]);
  assert.equal(first.match(/caelos-desktop-button-answer /g).length, 3, 'two answers and Other');
  // The name of the card is the title in the copy that shows.
  const [, named] = /aria-labelledby="([^"]+)"/.exec(drawn);
  assert.match(first, new RegExp(`id="${named}"`));
  assert.match(first, /aria-label="Suggested answers"/);
  assert.doesNotMatch(drawn, /while you write/);
});

test('the menu: one copy of each group, its heading names it, and the setting of the app reaches the rows', async () => {
  const item = result('mobile', 'FlowItemMenu');
  assert.deepEqual(item.manifest.host.settings, ['compact', 'default', 'comfortable']);
  const drawn = await html(every.mobile.files, 'mobile', exampleJsx(item, { host: 'comfortable' }));
  const groups = drawn.split('class="caelos-mobile-flow-item-menu__group"').slice(1);
  assert.equal(groups.length, 2);
  assert.match(drawn, /aria-label="Chat actions"/);
  assert.match(drawn, /<div[^>]*aria-label="Weekly planning"[^>]*class="caelos-mobile-flow-item-menu__group"/);
  assert.equal(drawn.match(/role="group"/g).length, 2);
  assert.equal(drawn.match(/aria-label="Weekly planning"/g).length, 1, 'a group with no heading has no name');
  assert.equal(drawn.match(/role="separator"/g).length, 2);
  assert.match(drawn, /data-host="comfortable"/);
  assert.equal(drawn.match(/<button[^>]*data-size="comfortable"/g).length, 3);
  assert.equal(drawn.match(/viewBox="[\d.]+ [\d.]+ 24 24"/g).length, 3);
  const css = file('mobile', 'FlowItemMenu.css');
  assert.match(css, /:where\(\[data-host="comfortable"\]\) \{[^}]*--host-touch-target: var\(--base-size-px-54\)/);
  assert.match(css, /min-height: var\(--host-touch-target\)/);
  assert.match(css, /:where\(\.caelos-mobile-flow-item-menu__group\[data-first\]\) \.caelos-mobile-flow-item-menu__separator \{\n {2}display: none/);
  assert.match(drawn, /data-first/);
});

test('a prop on the card with an ARIA name goes to the root, and a check mark is there only when it is true', async () => {
  const draw = (jsx) => html(every.desktop.files, 'desktop', jsx);
  const picked = await draw('<C.ButtonAnswer label="A" selected />');
  assert.match(picked, /aria-pressed="true"/);
  assert.match(picked, /<svg/);
  const open = await draw('<C.ButtonAnswer label="A" />');
  assert.match(open, /aria-pressed="false"/);
  assert.doesNotMatch(open, /<svg/);
});

// The cards of the desktop, where the cards in `bodies` have a behavior file with that body.
function behaving(bodies, needs = {}) {
  const ids = new Map(Object.keys(bodies).map((short) => [cardNamed(short).id, short]));
  const { files, results } = writeAll('desktop', { by: { ...accepting(), behavior: (id) => ids.has(id) } });
  for (const [id, short] of ids) {
    const name = results.find(({ card }) => card.id === id).name;
    files[`/src/behavior/${id}.ts`] = `import type { ${name}Behavior, ${name}Props } from '../../generated/components/desktop/${name}';
export type BehaviorProps = ${needs[short] ?? '{ tell: (said: string) => void }'};
export function useBehavior(props: ${name}Props): ${name}Behavior {\n  return ${bodies[short]};\n}\n`;
  }
  return { files, results, reasons: results.flatMap(({ reasons = [] }) => reasons), example: (name, more = 'behavior={{ tell: () => {} }}') => exampleJsx(results.find((item) => item.name === name), { more }) };
}

test('a card with a behavior file calls it, for each part, each copy and the state that only code knows', async () => {
  const { files, reasons, example } = behaving({
    'button-menu-row': '{ parts: { root: { title: `asks ${props.label}` } }, state: { confirming: props.disabled !== true } }',
    'alert-question': '{ parts: { question: (at) => ({ hidden: at !== 1 }), next: (at) => ({ title: `to ${at + 2}` }), other: () => ({ "aria-pressed": true }) } }',
    'alert-permission': '{ parts: { deny: { onClick: () => props.behavior.tell("no"), title: "no" } } }',
  });
  assert.deepEqual(reasons, []);
  assert.deepEqual(diagnostics(files), []);
  const row = await html(files, 'desktop', '<C.ButtonMenuRow icon="Archive" label="Archive" confirm behavior={{ tell: () => {} }} />');
  assert.match(row, /title="asks Archive"/);
  assert.match(row, />Are you sure\?</);
  assert.match(row, /data-confirming/);
  const questions = await html(files, 'desktop', example('AlertQuestion'));
  const second = questions.split('class="caelos-desktop-alert-question__question"')[2];
  assert.match(second, new RegExp(`id="${/aria-labelledby="([^"]+)"/.exec(questions)[1]}"`), 'the name is the title in the copy that shows');
  assert.match(questions, /title="to 3"/);
  assert.match(questions, /aria-pressed="true"/);
  assert.match(await html(files, 'desktop', example('AlertPermission')), /title="no"/);
});

test('what the behavior file needs is one required prop, and it never reaches the element', async () => {
  const { files, example } = behaving({ 'alert-permission': '{ parts: { root: { title: Object.keys(props).sort().join() } } }' });
  const use = (jsx) => diagnostics({ ...files, '/use.tsx': `import { AlertPermission } from '${folder('desktop')}index';\nexport const used = ${jsx};\n` });
  assert.deepEqual(use('<AlertPermission title="Run it?" behavior={{ tell: () => {} }} />'), []);
  assert.match(use('<AlertPermission title="Run it?" />').join('\n'), /'behavior' is missing/);
  assert.match(use('<AlertPermission title="Run it?" behavior={{}} />').join('\n'), /'tell' is missing/);
  const drawn = await html(files, 'desktop', example('AlertPermission'));
  assert.match(drawn, /title="behavior,command,description,title"/, 'the behavior file gets it with the other props');
  assert.doesNotMatch(drawn, / behavior=/);
  // A card with no behavior file has no such prop.
  assert.match(diagnostics({ ...every.desktop.files, '/use.tsx': `import { Button } from '${folder('desktop')}index';\nexport const used = <Button label="x" behavior={{}} />;\n` }).join('\n'), /'behavior' does not exist/);
});

test('a held card with a behavior file gets its own from the app in a slot, and from the behavior file of the holder in a fixed part', () => {
  const held = 'button-answer';
  const holder = 'alert-question';
  // The answers are a slot. Other is a part that the card itself fills.
  const gives = behaving({ [held]: '{ parts: {} }', [holder]: '{ parts: { other: () => ({ behavior: { tell: props.behavior.tell } }) } }' });
  assert.deepEqual(gives.reasons, []);
  assert.deepEqual(diagnostics(gives.files), []);
  const use = (answer) => diagnostics({ ...gives.files, '/use.tsx': `import { AlertQuestion } from '${folder('desktop')}index';
const tell = () => {};
export const used = <AlertQuestion question={[{ title: 'Which?', answer: [${answer}] }]} behavior={{ tell }} />;\n` });
  assert.deepEqual(use("{ label: 'This', behavior: { tell } }"), []);
  assert.match(use("{ label: 'This' }").join('\n'), /'behavior' is missing/);
  assert.match(use("'This'").join('\n'), /'string' is not assignable/, 'one word cannot give two things');

  const silent = behaving({ [held]: '{ parts: {} }', [holder]: '{ parts: {} }' });
  assert.match(diagnostics(silent.files).join('\n'), /'other' is missing/);
  assert.deepEqual(behaving({ [held]: '{ parts: {} }' }).reasons,
    ['other: controls.shared.button-answer has a behavior file, so overlays.shared.alert-question needs one that gives it its behavior']);
});

test('the real Deny compiles against the written Permission card', () => {
  assert.deepEqual(diagnostics(permissionWithDeny()), []);
});

test('a part that code hides is hidden, whatever its display is', () => {
  for (const platform of PLATFORMS) {
    for (const { name, files } of every[platform].results) {
      const last = blocks(files[`${name}.css`]).at(-1);
      assert.match(last.selector, /:where\(\[hidden\]\)/);
      assert.deepEqual(last.lines, { display: 'none' });
    }
  }
});

// ---------------------------------------------------------------- what is refused

const VALUE = /^value \{[\w.-]+\}: (?:draft|unverified-status|unknown-platform|platform-mismatch|conflicting-platform) /;
const SENTENCE = /^behavior of [\w.-]+: no test for "[^"]+"$/;

test('the real audit refuses for a status, a platform or a behavior with no test, and for nothing else', () => {
  let refused = 0;
  for (const platform of PLATFORMS) {
    for (const { reasons = [], name } of writeAll(platform, { by: audit }).results) {
      refused += reasons.length ? 1 : 0;
      for (const reason of reasons) assert.ok(VALUE.test(reason) || SENTENCE.test(reason), `${platform} ${name}: ${reason}`);
    }
  }
  assert.ok(refused > 0);
});

// A small catalog of its own, so that a later change of a real status does not change what these tests mean.
const leaf = (value, own, type = 'dimension') => ({ $type: type, $value: value, $extensions: { 'app.caelos': { status: 'canon', lifecycle: 'promoted', platform: 'shared', ...own } } });
function withValue(name, node) {
  const own = structuredClone(catalog);
  const keys = name.split('.');
  const parent = keys.slice(0, -1).reduce((at, key) => { at[key] ??= {}; return at[key]; }, own);
  parent[keys.at(-1)] = node;
  const from = { ...recipes, catalog: { ...recipes.catalog, values: new Map(recipes.catalog.values).set(name, { t: node.$type, v: node.$value, s: 'canon' }) } };
  const real = cardAudit({ root, catalog: own });
  // Only the value under test is judged.
  return { from, by: { ...accepting(real), value: (link, platform) => (link === name ? real.value(link, platform) : []) } };
}
const px = { value: 3, unit: 'px' };
const height = (link) => (card) => { card.fixed.anatomy.root.height = `{${link}}`; };

test('refused: a draft value, also when the draft is further down', () => {
  assert.equal(changed('button', height('test.good'), withValue('test.good', leaf(px, {}))).status, 'clean');
  const draft = changed('button', height('test.draft'), withValue('test.draft', leaf(px, { status: 'draft', lifecycle: 'draft' })));
  assert.deepEqual(draft.reasons.map((reason) => reason.split(' ').slice(0, 3).join(' ')), ['value {test.draft}: draft']);
  const options = withValue('test.top', leaf('{test.low}', {}));
  assert.match(changed('button', height('test.top'), options).reasons.join('\n'), /value \{test.top\}: missing-dependency .*test\.low/);
});

test('refused: a value for the other platform, and a value that states none', () => {
  const options = withValue('test.phone', leaf(px, { platform: 'mobile' }));
  const { reasons } = changed('button', height('test.phone'), options);
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /^value \{test\.phone\}: platform-mismatch .*desktop/);
  assert.equal(changed('button', height('test.phone'), { ...options, platform: 'mobile' }).status, 'clean');
  const silent = leaf(px, {});
  delete silent.$extensions['app.caelos'].platform;
  assert.match(changed('button', height('test.silent'), withValue('test.silent', silent)).reasons.join('\n'), /^value \{test\.silent\}: unknown-platform /);
});

test('refused: a prop that changes with the size of the space, or with the mouse', () => {
  const rule = (when) => (card) => { card.fixed.rules.push({ id: 'odd', when, allow: { props: { size: 'lg' } } }); };
  assert.match(changed('alert-permission', rule({ container: { max: '300px' } })).reasons.join('\n'), /rule odd: .*allow.*props.*container/);
  const mouse = (card) => { card.fixed.rules.push({ id: 'odd', when: { state: 'hover' }, label: { textContent: 'Now' } }); };
  assert.match(changed('button', mouse).reasons.join('\n'), /rule odd: .*label.*textContent.*hover/);
});

test('refused: a glyph with no drawing, wherever the card names it', () => {
  const none = NONE;
  const says = (change, short = 'alert-permission') => changed(short, change, { by: undrawn() }).reasons.join('\n');
  assert.match(says((card) => { card.fixed.anatomy.icon.props.glyph = none; }), /glyph NoDrawing: no drawing/);
  assert.match(says((card) => { card.fixed.anatomy.allow.slots['keyboard-shortcut'] = ['Command', none]; }), /glyph NoDrawing: no drawing/);
  assert.match(says((card) => { card.examples.default.icon = none; }, 'button'), /glyph NoDrawing: no drawing/);
  assert.match(says((card) => { card.examples.default.glyph = none; }, 'icon'), /glyph NoDrawing: no drawing/);
});

test('refused: a sentence with no test', () => {
  const untested = cardAudit({ root, catalog, tests: path.join(root, 'tests/no-such-folder') });
  const by = { ...audit, value: () => [], sentence: (id, key) => (key === 'deny' ? [] : untested.sentence(id, key)) };
  const { reasons } = write('alert-permission', { by });
  const own = reasons.filter((reason) => reason.includes('alert-permission'));
  assert.deepEqual(own, ['open', 'clarify', 'allow', 'keyboard'].map((key) => `behavior of overlays.shared.alert-permission: no test for "${key}"`));
});

test('refused: two cards with the same name on one platform', () => {
  const twin = { ...structuredClone(cardNamed('button')), id: 'patterns.shared.button' };
  const from = { ...recipes, cards: new Map(recipes.cards).set(twin.id, twin) };
  assert.match(changed('button', () => {}, { from }).reasons.join('\n'), /are both called Button/);
});

test('a rule on a number or on words: the component says the value that the rule looks for', () => {
  const { files } = changed('button', (card) => {
    card.props.count = { type: 'number', default: 3 };
    card.props.note = { type: 'string' };
    card.fixed.rules.push({ id: 'n', when: { count: 3, note: 'a "b"' }, root: { color: '{sys.color.danger}' } });
  });
  assert.match(files['Button.css'], /\[data-count="3"\]\[data-note="a \\"b\\""\]/);
  assert.match(files['Button.tsx'], /data-count=\{count\}/);
  assert.match(files['Button.tsx'], /data-note=\{note\}/);
  assert.doesNotMatch(files['Button.tsx'], /data-label=/, 'words that no rule looks for stay out');
});

test('a description cannot end the comment that it is in', () => {
  const { files } = changed('button', (card) => { card.description = 'Ends */ here.'; });
  assert.deepEqual(diagnostics({ ...writeAll('desktop', { by: accepting() }).files,
    ...Object.fromEntries(Object.entries(files).map(([name, text]) => [folder('desktop') + name, text])) }), []);
});

test('refused: a name that the component cannot use', () => {
  for (const name of ['class', 'default', 'id', 'held', 'rest', 'props', 'parts', 'state', 'host', 'behavior']) {
    const { status, reasons } = changed('button', (card) => { card.props[name] = { type: 'string' }; });
    assert.equal(status, 'refused', name);
    assert.ok(reasons.some((reason) => reason.startsWith(`${name}: `)), name);
  }
  assert.match(changed('button', (card) => { card.props['is-label-hidden'] = { type: 'string' }; }).reasons.join('\n'), /is-label-hidden: .*isLabelHidden/);
});

test('refused: a card that holds itself, also through another card', () => {
  const holding = (id, inner) => {
    const card = structuredClone(cardNamed('button'));
    card.id = id;
    for (const part of Object.values(card.fixed.anatomy)) if (part.component) part.component = inner;
    return card;
  };
  const one = holding('patterns.shared.one', 'patterns.shared.two');
  const two = holding('patterns.shared.two', 'patterns.shared.one');
  const from = { ...recipes, cards: new Map(recipes.cards).set(one.id, one).set(two.id, two) };
  const { status, reasons } = writeCard(one, { recipes: from, platform: 'desktop', audit: accepting() });
  assert.equal(status, 'refused');
  assert.match(reasons.join('\n'), /patterns\.shared\.one holds itself/);
});

test('refused: every reason is named, not only the first, and the reasons of a card inside too', () => {
  const options = withValue('test.draft', leaf(px, { status: 'draft', platform: 'mobile' }));
  const { reasons } = changed('button', (card) => {
    card.fixed.anatomy.root.height = '{test.draft}';
    card.examples.default.icon = NONE;
    card.fixed.rules.push({ id: 'odd', when: { container: { max: '300px' } }, label: { textContent: 'Now' } });
  }, { ...options, by: { ...undrawn(options.by), sentence: (id, key) => [`behavior of ${id}: no test for "${key}"`] } });
  for (const part of [/draft/, /platform-mismatch/, /NoDrawing/, /rule odd/, /no test for "isLabelHidden"/]) assert.match(reasons.join('\n'), part);
  const icon = cardNamed('icon');
  const outer = write('button', { by: { ...accepting(), value: (link) => (link === 'base.size.px-24' ? ['value {base.size.px-24}: draft x'] : []) } });
  assert.deepEqual(outer.reasons, ['value {base.size.px-24}: draft x'], `Button holds ${icon.id}`);
});

// ---------------------------------------------------------------- colours

// The palette job on main reads the engine and what it writes, and it refuses every colour by name.
test('neither the writer nor what it writes holds a colour of its own', () => {
  const lib = path.join(root, 'atelier-engine/lib');
  const files = { ...every.desktop.files, ...every.mobile.files };
  for (const name of readdirSync(lib).filter((one) => one.startsWith('card-'))) files[name] = readFileSync(path.join(lib, name), 'utf8');
  for (const [name, text] of Object.entries(files)) assert.deepEqual(scanText(text, { allowed: new Set() }), [], name);
});

// ---------------------------------------------------------------- the audit

test('the audit accepts a font', () => {
  assert.deepEqual(audit.value('primitives.shared.typography.family.ui', 'desktop'), []);
});

test('a sentence counts as tested when the behavior check names it', () => {
  const folderOfTests = mkdtempSync(path.join(tmpdir(), 'caelos-behavior-'));
  try {
    writeFileSync(path.join(folderOfTests, 'a.b.card.check.mjs'), "test('open', () => {});\ntest(\"close\", async () => {});\n// test('keyboard')\n");
    const own = cardAudit({ root, catalog, tests: folderOfTests });
    assert.deepEqual(own.sentence('a.b.card', 'open'), []);
    assert.deepEqual(own.sentence('a.b.card', 'close'), []);
    assert.deepEqual(own.sentence('a.b.card', 'keyboard'), ['behavior of a.b.card: no test for "keyboard"']);
    assert.deepEqual(own.sentence('a.b.other', 'open'), ['behavior of a.b.other: no test for "open"']);
  } finally { rmSync(folderOfTests, { recursive: true }); }
});

// ---------------------------------------------------------------- a new card needs no new code

test('a new card with a new id is written, compiles and draws', async () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'caelos-recipes-'));
  try {
    cpSync(path.join(root, 'recipes'), copy, { recursive: true });
    writeFileSync(path.join(copy, 'patterns.shared.notice-strip.yaml'), `id: patterns.shared.notice-strip
isVariantOf: none
description: A strip with a few words and one action.
tier: 4
platform: shared
lifecycle: draft
slots:
  title: { part: title, accepts: [text], min: 1, max: 1 }
  description: { part: description, accepts: [text], max: 1 }
  icon: { part: icon, accepts: [component:primitives.shared.icon], max: 1 }
props:
  selected: { type: boolean, default: true }
  disabled: { type: boolean, default: false }
examples:
  default: { title: Saved, icon: Check }
fixed:
  anatomy:
    root:
      contains: [header, description, close]
      display: grid
      gap: "{base.space.px-8}"
      padding: "{base.space.px-8}"
      background-color: "{sys.color.elevated-2}"
    header:
      contains: [icon, title]
      display: flex
    icon: { component: primitives.shared.icon, width: 15px, height: 15px }
    title: { font-weight: "{base.type.weight.semibold}" }
    description: {}
    close:
      component: controls.shared.button
      slots: { label: Close, icon: X }
      props: { variant: text, isLabelHidden: true }
      justify-self: end
  rules:
    - { id: folded, when: { selected: false }, description: { display: none }, close: { props: { variant: tonal }, slots: { icon: none } } }
    - { id: off, when: { state: disabled }, root: { opacity: 0.5 } }
  behavior:
    close: The strip goes away.
  accessibility: { role: status, aria-live: polite, aria-labelledby: title, close: { aria-expanded: selected } }
`);
    const from = loadRecipes(copy, { catalog: recipes.catalog });
    assert.deepEqual(formatFindings(copy, recipes.catalog), []);
    for (const platform of PLATFORMS) {
      const { files, results } = writeAll(platform, { from });
      const item = results.find(({ name }) => name === 'NoticeStrip');
      assert.deepEqual(item.reasons ?? [], []);
      assert.deepEqual(diagnostics(files), []);
      const open = await html(files, platform, '<C.NoticeStrip title="Saved" icon="Check" disabled />');
      assert.match(open, /^<div [^>]*role="status"/);
      assert.match(open, /aria-live="polite"/);
      assert.match(open, /data-disabled/);
      assert.match(open, /aria-expanded="true"/);
      assert.doesNotMatch(open, /__description/);
      const shut = await html(files, platform, '<C.NoticeStrip title="Saved" selected={false} description="All of it" />');
      assert.match(shut, /<button[^>]*data-variant="tonal"/);
      assert.doesNotMatch(shut, /<svg/);
      assert.match(files[`${folder(platform)}NoticeStrip.css`], /:where\(\[data-disabled\]\) \{\n {2}opacity: 0\.5/);
      assert.match(files[`${folder(platform)}NoticeStrip.css`], /:where\(\.caelos-\w+-notice-strip:not\(\[data-selected\]\)\) \.caelos-\w+-notice-strip__description/);
    }
  } finally { rmSync(copy, { recursive: true }); }
});

test('every variable in the written styles and drawings is one that the design system publishes', () => {
  const published = new Set([...tokens.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((match) => match[1]));
  for (const platform of PLATFORMS) {
    for (const [name, text] of Object.entries(every[platform].files)) {
      const used = [...text.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]).filter((variable) => !variable.startsWith('--host-'));
      assert.deepEqual([...new Set(used)].filter((variable) => !published.has(variable)), [], name);
    }
  }
});

test('the real audit says yes to a new card whose values are all accepted', () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'caelos-recipes-'));
  try {
    cpSync(path.join(root, 'recipes'), copy, { recursive: true });
    writeFileSync(path.join(copy, `${NOTICE_LINE.id}.yaml`), NOTICE_LINE.text);
    const from = loadRecipes(copy, { catalog: recipes.catalog });
    assert.deepEqual(formatFindings(copy, recipes.catalog), []);
    const { status, reasons, manifest } = write('notice-line', { from, by: audit });
    assert.deepEqual([status, reasons], ['clean', undefined]);
    assert.ok(manifest.values.includes('base.space.px-8') && manifest.values.includes('sys.color.danger'));
  } finally { rmSync(copy, { recursive: true }); }
});

test('the writer names no component', () => {
  const lib = path.join(root, 'atelier-engine/lib');
  const written = readdirSync(lib).filter((name) => /^card-.*\.mjs$/.test(name)).map((name) => readFileSync(path.join(lib, name), 'utf8')).join('\n');
  for (const id of recipes.lib.keys()) if (id !== 'defaults') assert.ok(!written.includes(id), id);
  assert.doesNotMatch(written, /\b(?:primitives|controls|overlays|patterns|units|regions)\.shared\b/);
});
