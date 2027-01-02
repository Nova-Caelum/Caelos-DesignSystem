import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

import { parseJsonSchema, validateJsonOutput } from '../atelier-engine/lib/clean-run.mjs';
import { observe, runCli } from '../atelier-engine/steps/observe.mjs';
import { serveStatic } from '../scripts/behaviour-check/run-behaviours.mjs';

const execFileAsync = promisify(execFile);
const repository = fileURLToPath(new URL('..', import.meta.url));
const fixture = path.join(repository, 'tests', 'fixtures', 'observe');
const observeStep = path.join(repository, 'atelier-engine', 'steps', 'observe.mjs');
const observedSchema = path.join(repository, 'atelier-engine', 'contracts', 'observed.schema.json');
const pageStates = [
  { name: 'rest', before: [] },
  {
    name: 'draft',
    before: [{ fill: { role: 'textbox', name: 'Message' }, value: 'hello' }],
  },
];
const styleProperties = [
  'background-color',
  'color',
  'border-top-color',
  'border-top-width',
  'border-top-left-radius',
  'width',
  'height',
  'padding-top',
  'padding-left',
  'font-size',
  'font-weight',
  'line-height',
  'opacity',
];

function need(id, observedAs) {
  return {
    id,
    what: `Fixture need ${id}`,
    purpose: `Observe ${id}`,
    role: observedAs?.role ?? 'visual',
    states: [],
    parts: [],
    ...(observedAs ? { observedAs } : {}),
    triggers: ['none'],
  };
}

function wireframe(needs) {
  return {
    container: 'plain',
    arrangement: [{ region: 'main', needs: needs.map(({ id }) => id) }],
    needs,
  };
}

async function withFixture(run) {
  const server = await serveStatic(fixture);
  try {
    return await run(server.url);
  } finally {
    await server.close();
  }
}

async function withHtmlFixture(t, html, run) {
  const folder = mkdtempSync(path.join(tmpdir(), 'engine-observe-page-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(path.join(folder, 'index.html'), html);
  const server = await serveStatic(folder);
  try {
    return await run(server.url);
  } finally {
    await server.close();
  }
}

test('observe records computed styles, disabled state, and state-specific accessible names', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([
        need('composer-action', { role: 'button', name: 'Compose' }),
        need('start-action', { role: 'button', name: 'Start' }),
        need('send-action', { role: 'button', name: 'Send' }),
        need('semantic-only'),
      ]),
      pageStates,
    });

    assert.equal(observe.length, 1, 'observe must accept one object argument');
    assert.deepEqual(result.pageStates, ['rest', 'draft']);
    assert.equal(result.needs['composer-action'].found, true);
    assert.equal(result.needs['composer-action'].states.rest.disabled, true);
    assert.equal(result.needs['composer-action'].states.draft.disabled, false);
    assert.equal(
      result.needs['composer-action'].states.rest.style['background-color'],
      'rgb(37, 37, 46)',
    );
    assert.equal(
      result.needs['composer-action'].states.draft.style['background-color'],
      'rgb(103, 139, 236)',
    );
    assert.deepEqual(Object.keys(result.needs['composer-action'].states.rest.style), styleProperties);
    assert.deepEqual(result.needs['composer-action'].states.rest.box, [34, 34]);
    assert.equal(result.needs['composer-action'].states.rest.text, 'Compose');
    assert.equal(result.needs['composer-action'].states.rest.visible, true);

    assert.equal(result.needs['start-action'].states.rest.text, 'Mode');
    assert.deepEqual(result.needs['start-action'].states.draft, { present: false });
    assert.deepEqual(result.needs['send-action'].states.rest, { present: false });
    assert.equal(result.needs['send-action'].states.draft.text, 'Mode');
    assert.deepEqual(result.needs['semantic-only'], { found: false, reason: 'no observedAs' });
  });
});

test('observe records a need missing from every state as unobserved instead of failing', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([
        need('composer-action', { role: 'button', name: 'Compose' }),
        need('missing-action', { role: 'button', name: 'Missing' }),
      ]),
      pageStates,
    });

    assert.deepEqual(result.needs['missing-action'], { found: false, reason: 'absent in every page state' });
    assert.deepEqual(result.unobserved, ['missing-action']);
    assert.equal(result.needs['composer-action'].found, true);
  });
});

test('a. observe finds a visual need by its data-part and records its box', async (t) => {
  await withHtmlFixture(t, `<!doctype html>
    <html lang="en">
      <body>
        <div data-part="grabber" style="width:34px;height:6px;background:#888"></div>
      </body>
    </html>`, async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('sheet-grabber', { part: 'grabber' })]),
      pageStates: [{ name: 'rest', before: [] }],
    });

    assert.equal(result.needs['sheet-grabber'].found, true);
    assert.equal(result.needs['sheet-grabber'].states.rest.present, undefined);
    assert.equal(result.needs['sheet-grabber'].states.rest.box[0], 34);
  });
});

test('b. observe records a missing data-part as absent in every page state', async (t) => {
  await withHtmlFixture(t, '<!doctype html><html lang="en"><body></body></html>', async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('missing-part', { part: 'missing' })]),
      pageStates: [{ name: 'rest', before: [] }],
    });

    assert.deepEqual(result.needs['missing-part'], {
      found: false,
      reason: 'absent in every page state',
    });
  });
});

test('c. observe refuses an invalid part locator with a Next line', async () => {
  await assert.rejects(
    observe({
      url: 'http://example.test/',
      wireframe: wireframe([need('bad-part', { part: 'Bad Name' })]),
      pageStates: [{ name: 'rest', before: [] }],
    }),
    (error) => /need "bad-part" has an invalid observedAs/u.test(error.message)
      && /part matching/u.test(error.message)
      && /Next: /u.test(error.message),
  );
});

test('observe opens a surface with a click action and observes what it reveals', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('menu-pick', { role: 'menuitem', name: 'Pick' })]),
      pageStates: [
        { name: 'rest', before: [] },
        { name: 'menu', before: [{ click: { role: 'button', name: 'Open menu' } }] },
      ],
    });

    const pick = result.needs['menu-pick'];
    assert.equal(pick.found, true);
    assert.equal(pick.states.menu.visible, true);
    // The menu fades in over 400ms; Observe must read it after the transition ends.
    assert.equal(pick.states.menu.style.opacity, '1');
    assert.deepEqual(pick.states.rest, { present: false });
    assert.deepEqual(result.unobserved ?? [], []);
  });
});

test('observe selects an option in a native select before measuring the page state', async (t) => {
  await withHtmlFixture(t, `<!doctype html>
    <html lang="en">
      <body>
        <label>State
          <select aria-label="State">
            <option value="ready">ready</option>
            <option value="error">error</option>
          </select>
        </label>
        <main></main>
        <script>
          const state = document.querySelector('select');
          const main = document.querySelector('main');
          state.addEventListener('change', () => {
            main.replaceChildren();
            if (state.value === 'error') {
              const message = document.createElement('button');
              message.setAttribute('aria-label', 'Error state');
              message.textContent = 'Error state';
              main.append(message);
            }
          });
        </script>
      </body>
    </html>`, async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('error-message', { role: 'button', name: 'Error state' })]),
      pageStates: [{
        name: 'error',
        before: [{ select: { role: 'combobox', name: 'State' }, value: 'error' }],
      }],
    });

    assert.equal(result.needs['error-message'].found, true);
    assert.equal(result.needs['error-message'].states.error.visible, true);
  });
});

test('observe names the page state and action when a select locator matches no elements', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('composer-action', { role: 'button', name: 'Compose' })]),
        pageStates: [{
          name: 'missing-select',
          before: [{ select: { role: 'combobox', name: 'State' }, value: 'error' }],
        }],
      }),
      (error) => /page state "missing-select" before action 1 locator \(combobox, "State"\) matched 0 elements/u.test(error.message),
    );
  });
});

test('each page state starts from fresh storage, so an earlier state cannot change a later one', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('forgettable', { role: 'button', name: 'Forgettable' })]),
      pageStates: [
        { name: 'remember', before: [{ click: { role: 'button', name: 'Remember' } }] },
        { name: 'after', before: [] },
      ],
    });

    assert.equal(result.needs.forgettable.states.after.visible, true);
  });
});

test('observe waits for a loading splash to release the page before acting', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url: `${url}?splash=6500`,
      wireframe: wireframe([need('composer-action', { role: 'button', name: 'Compose' })]),
      pageStates: [{ name: 'draft', before: [{ fill: { role: 'textbox', name: 'Message' }, value: 'hello' }] }],
    });

    assert.equal(result.needs['composer-action'].states.draft.disabled, false);
  });
});

test('observe names the page state and action when a click cannot complete', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('composer-action', { role: 'button', name: 'Compose' })]),
        pageStates: [{ name: 'covered', before: [{ click: { role: 'button', name: 'Compose' } }] }],
      }),
      (error) => /page state "covered" before action 1 could not click \(button, "Compose"\)/u.test(error.message)
        && /Next: /u.test(error.message),
    );
  });
});

test('observe refuses a page state whose animations never settle and names them', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('composer-action', { role: 'button', name: 'Compose' })]),
        pageStates: [{ name: 'slow', before: [{ click: { role: 'button', name: 'Start slow' } }] }],
      }),
      (error) => /page state "slow" still had animations running after 5000ms: Start slow/u.test(error.message)
        && /Next: /u.test(error.message),
    );
  });
});

test('observe refuses a before action that is not fill, click, or select and names all three shapes', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('composer-action', { role: 'button', name: 'Compose' })]),
        pageStates: [{ name: 'hover', before: [{ hover: { role: 'button', name: 'Compose' } }] }],
      }),
      (error) => /before action 1 is not a fill, click, or select action/u.test(error.message)
        && /"fill":\{"role":"\.\.\.","name":"\.\.\."\}/u.test(error.message)
        && /"click":\{"role":"\.\.\.","name":"\.\.\."\}/u.test(error.message)
        && /"select":\{"role":"\.\.\.","name":"\.\.\."\}/u.test(error.message),
    );
  });
});

test('observe records repeated identical elements once with their instance count', async () => {
  await withFixture(async (url) => {
    const result = await observe({
      url,
      wireframe: wireframe([need('repeated-action', { role: 'button', name: 'Repeated' })]),
      pageStates: [pageStates[0]],
    });

    const rest = result.needs['repeated-action'].states.rest;
    assert.equal(rest.instances, 2);
    assert.equal(rest.style['background-color'], 'rgb(20, 20, 30)');
    assert.deepEqual(rest.box, [28, 28]);
    assert.equal(rest.text, 'First');
    assert.deepEqual(result.unobserved, []);
  });
});

test('observe refuses repeated elements that differ and names the property', async () => {
  await withFixture(async (url) => {
    await assert.rejects(
      observe({
        url,
        wireframe: wireframe([need('mixed-action', { role: 'button', name: 'Mixed' })]),
        pageStates: [pageStates[0]],
      }),
      (error) => error.message.includes('mixed-action')
        && error.message.includes('Mixed')
        && error.message.includes('matched 2 elements')
        && error.message.includes('background-color')
        && error.message.includes('rgb(200, 40, 40)')
        && error.message.includes('Next:'),
    );
  });
});

test('the CLI writes observed.json that validates against the observed schema', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));

  await withFixture(async (url) => {
    const input = wireframe([
      need('composer-action', { role: 'button', name: 'Compose' }),
      need('repeated-action', { role: 'button', name: 'Repeated' }),
      need('missing-action', { role: 'button', name: 'Missing' }),
      need('semantic-only'),
    ]);
    writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(input, null, 2)}\n`);
    writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
      originalUrl: url,
      rebuiltUrl: url,
      commit: '0123456789abcdef0123456789abcdef01234567',
      pageStates,
    }, null, 2)}\n`);

    const result = await execFileAsync(process.execPath, [observeStep, '--job', job], {
      cwd: repository,
      encoding: 'utf8',
    });
    assert.match(result.stdout, /observed\.json/u);

    const outputFile = path.join(job, 'observed.json');
    const output = JSON.parse(readFileSync(outputFile, 'utf8'));
    assert.equal(output.commit, '0123456789abcdef0123456789abcdef01234567');
    assert.deepEqual(output.pageStates, ['rest', 'draft']);
    assert.deepEqual(output.unobserved, ['missing-action']);
    assert.equal(output.needs['repeated-action'].states.rest.instances, 2);
    assert.match(result.stdout, /1 need unobserved: missing-action/u);
    const validator = parseJsonSchema(readFileSync(observedSchema, 'utf8'), 'observed.schema.json');
    assert.doesNotThrow(() => validateJsonOutput(outputFile, validator, 'observed.schema.json'));
  });
});

test('runCli writes observed.json and exits 2 when zero needs are measured', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-zero-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));

  await withFixture(async (url) => {
    writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(wireframe([
      need('semantic-only'),
      need('another-semantic-only'),
    ]), null, 2)}\n`);
    writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
      originalUrl: url,
      rebuiltUrl: url,
      commit: '0123456789abcdef0123456789abcdef01234567',
      pageStates: [{ name: 'rest', before: [] }],
    }, null, 2)}\n`);
    const logs = [];
    const errors = [];

    const exitCode = await runCli(['--job', job], {
      log: (message) => logs.push(message),
      error: (message) => errors.push(message),
    });

    assert.equal(exitCode, 2);
    const output = JSON.parse(readFileSync(path.join(job, 'observed.json'), 'utf8'));
    assert.deepEqual(Object.keys(output), ['url', 'commit', 'pageStates', 'needs', 'unobserved']);
    assert.match(errors.join('\n'), /measured 0 of 2 needs/u);
    assert.match(errors.join('\n'), /Next: give needs an observedAs, or check the page states/u);
  });
});

test('runCli reports the measured count and exits 0 when at least one need is measured', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-measured-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));

  await withFixture(async (url) => {
    writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(wireframe([
      need('composer-action', { role: 'button', name: 'Compose' }),
      need('semantic-only'),
    ]), null, 2)}\n`);
    writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
      originalUrl: url,
      rebuiltUrl: url,
      commit: '0123456789abcdef0123456789abcdef01234567',
      pageStates: [{ name: 'rest', before: [] }],
    }, null, 2)}\n`);
    const logs = [];
    const errors = [];

    const exitCode = await runCli(['--job', job], {
      log: (message) => logs.push(message),
      error: (message) => errors.push(message),
    });

    assert.equal(exitCode, 0);
    assert.match(logs.join('\n'), /measured 1 of 2 needs/u);
    assert.deepEqual(errors, []);
  });
});

test('the CLI refuses an original URL without HTTP 200 and gives the resume command', async (t) => {
  const job = mkdtempSync(path.join(tmpdir(), 'engine-observe-unreachable-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  writeFileSync(path.join(job, 'wireframe.json'), `${JSON.stringify(wireframe([
    need('composer-action', { role: 'button', name: 'Compose' }),
  ]), null, 2)}\n`);
  writeFileSync(path.join(job, 'observe.json'), `${JSON.stringify({
    originalUrl: 'http://127.0.0.1:1',
    rebuiltUrl: 'http://127.0.0.1:1',
    commit: '0123456789abcdef0123456789abcdef01234567',
    pageStates,
  }, null, 2)}\n`);

  await assert.rejects(
    execFileAsync(process.execPath, [observeStep, '--job', job], { cwd: repository, encoding: 'utf8' }),
    (error) => /start the original app at http:\/\/127\.0\.0\.1:1, then resume with ae try --resume/iu.test(error.stderr),
  );
});

const flowNeed = { ...need('flow', { role: 'button', within: { role: 'navigation', name: 'Flows' } }),
  states: ['aria-current', 'aria-disabled'] };

function flowPage(attribute = 'aria-current="page"', { widths = false } = {}) {
  return `<!doctype html><style>
    button { width: ${widths ? 'auto' : '100px'}; height: 32px; background: white }
    button[aria-current], button[aria-expanded], button[aria-pressed], button.different { background: blue }
    svg { width: 12px; height: 12px }
    button[aria-current] svg, button[aria-selected] svg, svg.different { color: blue }
  </style><button>Outside</button><nav aria-label="Flows">
    <button ${attribute}><svg aria-hidden="true"></svg>Chat</button>
    <button><svg aria-hidden="true"></svg>Task graph</button>
    <button><svg aria-hidden="true"></svg>Files</button>
    <button><svg aria-hidden="true"></svg>Apps</button>
  </nav>`;
}

test('observe records the current button and its child as selected and exits with unobserved disabled evidence', async (t) => {
  const glyph = need('glyph', { tag: 'svg', inside: 'flow' });
  const job = mkdtempSync(path.join(tmpdir(), 'observe-copy-groups-'));
  t.after(() => rmSync(job, { recursive: true, force: true }));
  await withHtmlFixture(t, flowPage(), async (url) => {
    const observedFile = path.join(job, 'observed.json');
    writeFileSync(path.join(job, 'wireframe.json'), JSON.stringify(wireframe([glyph, flowNeed])));
    writeFileSync(path.join(job, 'observe.json'), JSON.stringify({
      originalUrl: url, commit: '0123456789abcdef0123456789abcdef01234567', pageStates: [pageStates[0]],
    }));
    const errors = [];
    assert.equal(await runCli(['--job', job], { log() {}, error: message => errors.push(message) }), 0, errors.join('\n'));
    const validate = parseJsonSchema(readFileSync(observedSchema, 'utf8'), 'observed.schema.json');
    const { needs } = validateJsonOutput(observedFile, validate);
    assert.deepEqual(needs.flow.notObserved, ['disabled']);
    const rest = needs.flow.states.rest;
    assert.equal(rest.instances, 4);
    assert.equal(rest.text, 'Task graph');
    assert.equal(rest.style['background-color'], 'rgb(255, 255, 255)');
    assert.equal(rest.copies.length, 1);
    assert.deepEqual(rest.copies[0].as, ['selected']);
    assert.deepEqual(rest.copies[0].evidence, ['aria-current']);
    assert.equal(rest.copies[0].instances, 1);
    assert.equal(rest.copies[0].style['background-color'], 'rgb(0, 0, 255)');
    const child = needs.glyph.states.rest.copies[0];
    assert.deepEqual(child.as, ['selected']);
    assert.deepEqual(child.evidence, ['aria-current']);
    assert.equal(child.style.color, 'rgb(0, 0, 255)');
  });
});

test('observe rejects a differently coloured copy when nothing names its state', async (t) => {
  for (const [attribute, error] of [
    ['class="different"', /flow.*background-color.*instance 2/u],
    ['aria-expanded="true"', /flow.*card format has no word for aria-expanded/u],
    ['aria-pressed="true"', /flow.*aria-pressed is not in the states of the need/u],
    ['aria-current="page" aria-pressed="true"', /flow.*aria-pressed is not in the states of the need/u],
  ]) {
    await withHtmlFixture(t, flowPage(attribute), async (url) => {
      await assert.rejects(observe({ url, wireframe: wireframe([flowNeed]), pageStates: [pageStates[0]] }), error);
    });
  }
});

test('observe records widths in DOM order when button labels explain the width differences', async (t) => {
  await withHtmlFixture(t, flowPage('', { widths: true }), async (url) => {
    const { needs } = await observe({ url, wireframe: wireframe([flowNeed]), pageStates: [pageStates[0]] });
    const { instances, widths, box, copies } = needs.flow.states.rest;
    assert.equal(instances, 4);
    assert.equal(widths.length, instances);
    assert.equal(widths[0], box[0]);
    assert.ok(widths[1] > widths[0]);
    assert.deepEqual(copies, []);
  });
});

test('observe lists an attribute that changes no look and names no state', async (t) => {
  const page = flowPage().replace('<button><svg', '<button aria-haspopup="menu" aria-checked="true"><svg');
  await withHtmlFixture(t, page, async (url) => {
    const { needs } = await observe({ url, wireframe: wireframe([flowNeed]), pageStates: [pageStates[0]] });
    assert.deepEqual(needs.flow.states.rest.unnamed, ['aria-checked']);
    assert.deepEqual(needs.flow.states.rest.copies.map(copy => copy.as), [['selected']]);
  });
});

test('observe gives each child to its nearest copy and groups the children by the state of that copy', async (t) => {
  const child = need('glyph', { tag: 'svg', inside: 'flow' });
  const item = { ...need('flow', { role: 'listitem', within: { role: 'list', name: 'Flows' } }), role: 'listitem',
    states: ['aria-current'] };
  const page = `<!doctype html><style>[aria-current] > svg { color: blue }</style>
    <div role="list" aria-label="Flows">
      <div role="listitem" aria-current="page"><svg></svg><svg></svg><div role="listitem"><svg></svg></div></div>
      <div role="listitem"><svg></svg><svg></svg><svg></svg></div>
    </div>`;
  await withHtmlFixture(t, page, async (url) => {
    const { needs } = await observe({ url, wireframe: wireframe([item, child]), pageStates: [pageStates[0]] });
    const { instances, copies } = needs.glyph.states.rest;
    assert.equal(instances, 6);
    assert.deepEqual(copies.map(copy => [copy.as, copy.instances]), [[['selected'], 2]]);
  });
});

test('observe requires exactly one within owner and at least one inside match per copy', async (t) => {
  const html = flowPage();
  const child = need('glyph', { tag: 'svg', inside: 'flow' });
  for (const [page, error] of [
    [html.replace('aria-label="Flows"', 'aria-label="Other"'), /flow.*Flows.*matched 0.*exactly one/u],
    [html + '<nav aria-label="Flows"></nav>', /flow.*Flows.*matched 2.*exactly one/u],
    [html.replace('<svg aria-hidden="true"></svg>', ''), /glyph.*copy 1.*matched 0/u],
    [flowPage('aria-selected="true"'), /glyph.*aria-selected is not in the states of the need "flow"/u],
    [html.replace('<svg aria-hidden="true"></svg>Files', '<svg></svg><svg class="different"></svg>Files'), /glyph.*differ in color/u],
  ]) {
    await withHtmlFixture(t, page, async (url) => {
      await assert.rejects(observe({ url, wireframe: wireframe([flowNeed, child]), pageStates: [pageStates[0]] }), error);
    });
  }
});
