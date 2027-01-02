// The sentences in the `behavior` of the menu that opens at the mouse, one test for each, named after its key. Real
// mouse and keyboard, on the written card.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bothBrowsers, draw } from '../helpers/drawn-cards.mjs';
import { writeAll } from '../helpers/written-cards.mjs';

const { files } = writeAll('desktop');
const browsers = bothBrowsers();

// Two tasks fill the page, so there is always one behind the menu. With a tabIndex, Safari gives them the keyboard too.
// `record` is what the app hears: the rows that ran, the presses on a task, and the keys that reach the page. `litRows`
// is the rows that have the soft highlight behind them. "Add Subtask" opens a dialog, "Rename" a field of the page.
const APP = `
  import { Fragment, StrictMode, useEffect } from 'react';
  const record = { heard: [], pressed: [], keys: [] };
  const litRows = () => [...document.querySelectorAll('[role=menuitem]')].filter((one) => getComputedStyle(one, '::before').content !== 'none').map((one) => one.textContent);
  Object.assign(window, { record, litRows });
  window.addEventListener('keydown', (event) => { record.keys.push(event.key); });
  function Dialog() {
    const button = useRef(null);
    useEffect(() => button.current.focus(), []);
    return <button id="dialog" ref={button}>Create</button>;
  }
  const middle = (element) => {
    const { left, width, bottom } = element.getBoundingClientRect();
    return { x: left + width / 2, y: bottom };
  };
  function App({ strict = false, more = [] }) {
    const [menu, setMenu] = useState(null);
    const [dialog, setDialog] = useState(false);
    const field = useRef(null);
    window.takeMenu = () => flushSync(() => setMenu(null));
    const ran = { 'Add Subtask': () => setDialog(true), Rename: () => field.current.focus(), Leave: () => window.takeMenu() };
    const row = (icon, label, given) => ({ icon, label, ...given, behavior: { onRun: () => { record.heard.push(label); ran[label]?.(); } } });
    const task = (name, top) => <button id={name} tabIndex={0} style={{ position: 'absolute', top, left: 0, width: '100%', height: 340 }}
      onClick={() => { record.pressed.push(name); }}
      onContextMenu={(event) => { event.preventDefault(); setMenu({ at: { x: event.clientX, y: event.clientY } }); }}
      onKeyDown={(event) => {
        if (event.key !== 'F10') return;
        event.preventDefault();
        setMenu({ at: middle(event.currentTarget), byKeyboard: true });
      }}>{name}</button>;
    const Mode = strict ? StrictMode : Fragment;
    return <Mode>
      <div style={{ height: 3000 }}>{task('one', 20)}{task('two', 380)}</div>
      <input id="field" ref={field} style={{ position: 'absolute', top: 740 }} />
      {dialog ? <Dialog /> : null}
      {menu ? <C.ContextMenu aria-label="Task actions" behavior={{ ...menu, onClose: () => setMenu(null) }} group={[
        { row: [row('Pencil', 'View / Edit'), row('Plus', 'Add Subtask'), row('StickyNotePlus', 'Add to Cycle…')] },
        { row: [row('TrendingUp', 'Promote to Module'), row('Copy', 'Duplicate')] },
        { row: [row('Folder', 'Move…'), row('Archive', 'Archive'), ...more.map((given) => row('Pencil', given.label, given))] },
      ]} /> : null}
    </Mode>;
  }
`;
const ROWS = ['View / Edit', 'Add Subtask', 'Add to Cycle…', 'Promote to Module', 'Duplicate', 'Move…', 'Archive'];
// Places in the window: [from the left, from the top].
const AT = [300, 200];
const OUTSIDE = [800, 600];
const EDGE = 12;

async function open(browser, { size, more = [], strict = false }) {
  const page = await draw(browser, files, 'desktop', `<App strict={${strict}} more={${JSON.stringify(more)}} />`, { app: APP, size });
  const menu = page.locator('[role=menu]');
  return Object.assign(page, {
    menu,
    row: (name) => page.getByRole('menuitem', { name, exact: true }),
    /** The menu is in its place, or gone. One that goes out keeps its motion until React takes it away, in a later task than the end of the motion. */
    still: () => page.waitForFunction(() => document.getAnimations().length === 0),
    /** Does `act`, and stops the motion that it starts. So a slow machine has the time to look at it. */
    async hold(act) {
      const held = page.evaluate(() => new Promise((done) => {
        const look = () => {
          const [one] = document.getAnimations();
          if (!one) return requestAnimationFrame(look);
          one.pause();
          done();
        };
        look();
      }));
      await act();
      await held;
    },
    go: () => page.evaluate(() => { for (const one of document.getAnimations()) one.play(); }),
    /** The motion that is held, at its first or its last moment. */
    motion: (at) => page.evaluate((end) => {
      const menu = document.querySelector('[role=menu]');
      const [one] = menu.getAnimations();
      const { duration, easing } = one.effect.getTiming();
      one.currentTime = end ? duration : 0;
      const { opacity, transform, transformOrigin } = getComputedStyle(menu);
      const corner = transformOrigin.split(' ').map((place, side) => (parseFloat(place) ? ['right', 'bottom'] : ['left', 'top'])[side]).join(' ');
      return [duration, easing, opacity, transform, corner];
    }, at === 'end'),
    resize: (width, height) => page.setViewportSize({ width, height }),
    rightClick: (place) => page.mouse.click(...place, { button: 'right' }),
    /** The middle of a row, for a mouse that is moved by hand. */
    async middle(name) {
      await page.still();
      const { x, y, width, height } = await page.row(name).boundingBox();
      return [x + width / 2, y + height / 2];
    },
    async moveTo(name) { await page.mouse.move(...await page.middle(name)); },
    async box() {
      await page.still();
      const { x, y, width, height } = await menu.boundingBox();
      return { left: x, top: y, right: x + width, bottom: y + height, width, height };
    },
    /** The rows that have the soft highlight behind them. The browser needs a moment to say what the mouse is on. */
    async lit(...names) {
      const read = () => page.evaluate(() => window.litRows());
      for (let wait = 0; wait < 20 && String(await read()) !== String(names); wait += 1) await page.waitForTimeout(25);
      assert.deepEqual(await read(), names);
    },
    /** What the app heard, whether the menu is there, and where the keyboard is. */
    async told(expected) {
      await page.still();
      const said = await page.evaluate(() => {
        const at = document.activeElement;
        return { ...window.record, open: document.querySelectorAll('[role=menu]').length, keyboard: at === document.body ? 'nowhere' : at.id || at.getAttribute('aria-label') || at.textContent };
      });
      assert.deepEqual(said, { heard: [], pressed: [], keys: said.keys, open: 0, keyboard: 'one', ...expected });
    },
  });
}

/** Every step on its own page: [its name, what a person does, how the page is]. The menu is open at AT, unless `closed`. */
const steps = (all) => async (t) => {
  for (const browser of await browsers()) {
    for (const [name, step, how = {}] of all) {
      await t.test(`${browser.browserType().name()}: ${name}`, async () => {
        const page = await open(browser, how);
        try {
          // A browser gives the keyboard to a button that is clicked, and Safari does not.
          await page.focus('#one');
          if (!how.closed) await page.rightClick(AT);
          await step(page);
          assert.deepEqual(page.messages, []);
        } finally {
          await page.close();
        }
      });
    }
  }
};
const near = (given, wanted, what) => assert.ok(Math.abs(given - wanted) <= 1, `${what}: ${given}, and it has to be ${wanted}`);
const OPEN = { open: 1, keyboard: 'Task actions' };
// The motion of the menu in the catalog, as the browser gives it back: its time in ms and its curve, then how the menu looks when it is not there.
const OPENS = [260, 'cubic-bezier(0.16, 1, 0.3, 1)'];
const CLOSES = [160, 'cubic-bezier(0.4, 0, 0.8, 0.3)'];
const AWAY = ['0', 'matrix(0.94, 0, 0, 0.94, 0, -7)'];

test('open', steps([
  ['a right-click opens it beside the mouse, and no row is lit', async (page) => {
    const { left, top } = await page.box();
    near(left, AT[0] + 2, 'the left edge');
    near(top, AT[1], 'the top');
    assert.deepEqual(await page.locator('[role=menuitem]').allTextContents(), ROWS);
    await page.told(OPEN);
    await page.lit();
  }],
  ['the same in StrictMode', async (page) => {
    near((await page.box()).left, AT[0] + 2, 'the left edge');
    await page.told(OPEN);
    await page.keyboard.press('Escape');
    await page.told();
  }, { strict: true }],
  ['the keyboard opens it under the middle of the control, and the first row is lit', async (page) => {
    await page.keyboard.press('Shift+F10');
    const { left, top } = await page.box();
    near(left, 502, 'the left edge');
    near(top, 360, 'the top');
    await page.told({ open: 1, keyboard: 'View / Edit' });
    await page.lit('View / Edit');
  }, { closed: true }],
  ['with no room on the right it opens on the left of the mouse', async (page) => {
    await page.rightClick([950, 200]);
    const { right, top } = await page.box();
    near(right, 948, 'the right edge');
    near(top, 200, 'the top');
  }, { closed: true }],
  ['with no room below it moves up, and it touches a mouse that is at the edge', async (page) => {
    for (const [y, bottom] of [[500, 700 - EDGE], [680, 700 - EDGE], [695, 695]]) {
      await page.rightClick([300, y]);
      near((await page.box()).bottom, bottom, `the bottom, with the mouse at ${y}`);
      await page.keyboard.press('Escape');
    }
  }, { closed: true, size: [1000, 700] }],
  ['it stays inside a narrow window, also one that is less wide than the menu', async (page) => {
    for (const width of [300, 150, 120]) {
      await page.resize(width, 800);
      await page.rightClick([width / 2, 100]);
      const { left, right } = await page.box();
      assert.ok(left >= EDGE - 1 && right <= width - EDGE + 1, `from ${left} to ${right} in a window of ${width}`);
      const cut = await page.$$eval('[role=menu], [role=menuitem]', (all) => all.filter((one) => one.scrollWidth > one.clientWidth).map((one) => one.textContent));
      assert.deepEqual(cut, [], `words that are cut off at ${width}`);
      await page.keyboard.press('Escape');
    }
  }, { closed: true }],
  ['a window that gets smaller keeps it inside', async (page) => {
    await page.rightClick([700, 500]);
    await page.resize(600, 560);
    await page.waitForTimeout(100);
    const { left, right, bottom } = await page.box();
    assert.ok(left >= 0 && right <= 600 && bottom <= 560, JSON.stringify({ left, right, bottom }));
  }, { closed: true }],
  ['a second right-click on the same task moves it to the new place', async (page) => {
    await page.rightClick([600, 300]);
    const { left, top } = await page.box();
    near(left, 602, 'the left edge');
    near(top, 300, 'the top');
    await page.told(OPEN);
    await page.lit();
  }],
  ['a right-click on another task opens the menu of that task there', async (page) => {
    await page.rightClick(OUTSIDE);
    near((await page.box()).left, OUTSIDE[0] + 2, 'the left edge');
    await page.told(OPEN);
  }, { size: [1200, 1000] }],
  ['the page does not scroll and takes no mouse, and after that it does again', async (page) => {
    const reached = () => page.evaluate(() => [window.scrollY, document.querySelector('#two').matches(':hover')]);
    await page.mouse.move(...OUTSIDE);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    assert.deepEqual(await reached(), [0, false]);
    await page.moveTo('Archive');
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    assert.equal((await reached())[0], 0, 'over the menu');
    await page.keyboard.press('Escape');
    await page.mouse.move(OUTSIDE[0], OUTSIDE[1] - 5);
    await page.waitForTimeout(100);
    assert.deepEqual(await reached(), [0, true]);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(300);
    assert.notEqual((await reached())[0], 0);
  }],
  ['it grows out of its corner at the mouse', async (page) => {
    for (const [place, corner] of [[AT, 'left top'], [[950, 200], 'right top'], [[300, 600], 'left top'], [[300, 695], 'left bottom']]) {
      await page.hold(() => page.rightClick(place));
      assert.deepEqual(await page.motion('start'), [...OPENS, ...AWAY, corner]);
      await page.go();
      await page.still();
      assert.equal(await page.menu.evaluate((element) => getComputedStyle(element).transform), 'none');
      await page.keyboard.press('Escape');
      await page.still();
    }
  }, { closed: true, size: [1000, 700] }],
  ['a person who asks for less motion gets none', async (page) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.rightClick(AT);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.menu.count(), 0);
  }, { closed: true }],
  ['in a low window it is 70% of the height, and it scrolls', async (page) => {
    const scrolled = () => page.evaluate(() => window.scrollY);
    const before = 30;
    await page.evaluate((to) => window.scrollTo(0, to), before);
    await page.waitForFunction((to) => window.scrollY === to, before);
    await page.rightClick(AT);
    near((await page.box()).height, 210, 'the height');
    assert.equal(await scrolled(), before);
    await page.keyboard.press('End');
    await page.told({ open: 1, keyboard: 'Archive' });
    const [{ left, top, bottom }, last] = [await page.box(), await page.row('Archive').boundingBox()];
    assert.ok(last.y + last.height <= bottom, 'the last row is in view');
    // Chrome without a window gives no wheel to the lowest 87px of a page, so the mouse is high in the menu.
    await page.mouse.move(left + 60, top + 60);
    await page.mouse.wheel(0, -500);
    await page.waitForFunction(() => document.querySelector('[role=menu]').scrollTop === 0, null, { timeout: 5000 });
    assert.equal(await scrolled(), before);
  }, { closed: true, size: [1000, 300] }],
  ['a screen reader hears its name and the words of the rows, and no drawing', async (page) => {
    assert.equal(await page.getByRole('menu', { name: 'Task actions', exact: true }).count(), 1);
    assert.equal(await page.getByRole('separator').count(), 2);
    for (const name of ROWS) assert.equal(await page.row(name).count(), 1, name);
    assert.deepEqual(await page.$$eval('[role=menu] svg', (all) => all.map((one) => one.getAttribute('aria-hidden'))), ROWS.map(() => 'true'));
    assert.deepEqual(await page.$$eval('button[id]', (all) => all.map((one) => Boolean(one.closest('[inert]')))), [true, true], 'the page behind it is not read');
  }],
  ['a drag over the rows selects no words', async (page) => {
    await page.moveTo('View / Edit');
    await page.mouse.down();
    await page.moveTo('Duplicate');
    await page.mouse.move(...OUTSIDE, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => String(getSelection())), '');
    await page.keyboard.press('ControlOrMeta+a');
    const all = await page.evaluate(() => String(getSelection()));
    assert.ok(!all.includes('Duplicate'), all);
  }],
  ['the row of the keyboard has the look of the row under the mouse, and no ring', async (page) => {
    const look = () => page.row('Add Subtask').evaluate((element) => ['', '::before'].map((layer) => {
      const { color, outlineColor, boxShadow, backgroundImage, filter, content } = getComputedStyle(element, layer || null);
      return { color, outlineColor, boxShadow, backgroundImage, filter, content };
    }));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.lit('Add Subtask');
    const byKey = await look();
    assert.match(byKey[0].outlineColor, /[/,] 0\)$/, 'nobody can see the outline');
    assert.equal(byKey[0].boxShadow, 'none');
    await page.moveTo('Duplicate');
    await page.moveTo('Add Subtask');
    await page.lit('Add Subtask');
    assert.deepEqual(await look(), byKey);
  }],
  ['when the system forces its own colours, only the lit row has a line around it', async (page) => {
    await page.emulateMedia({ forcedColors: 'active' });
    // Safari has no such colours, so no row has a line there.
    const forced = await page.evaluate(() => CSS.supports('forced-color-adjust', 'none'));
    const lined = async (...names) => assert.deepEqual(await page.$$eval('[role=menuitem]', (all) => all.filter((one) => {
      const { outlineStyle, outlineColor } = getComputedStyle(one);
      return outlineStyle !== 'none' && !/[/,] 0\)$/.test(outlineColor);
    }).map((one) => one.textContent)), forced ? names : []);
    await lined();
    await page.keyboard.press('ArrowDown');
    await page.lit('View / Edit');
    await lined('View / Edit');
    await page.moveTo('Duplicate');
    await page.lit('Duplicate');
    await lined('Duplicate');
    await page.mouse.down();
    await lined('Duplicate');
  }],
]));

test('activate', steps([
  ['a click runs the row, and the menu closes', async (page) => {
    await page.row('Duplicate').click();
    await page.told({ heard: ['Duplicate'] });
  }],
  ['two fast clicks run it once, and the second one does not reach the page', async (page) => {
    await page.row('Duplicate').dblclick();
    await page.told({ heard: ['Duplicate'] });
    await page.mouse.click(...OUTSIDE);
    await page.told({ heard: ['Duplicate'], pressed: ['two'], keyboard: 'two' });
  }],
  ['a press on one row that ends on another one runs the second', async (page) => {
    await page.moveTo('Duplicate');
    await page.mouse.down();
    await page.moveTo('Archive');
    await page.mouse.up();
    await page.told({ heard: ['Archive'] });
  }],
  ['a press on a row that ends outside runs nothing, and the menu stays', async (page) => {
    await page.moveTo('Duplicate');
    await page.mouse.down();
    await page.mouse.move(...OUTSIDE);
    await page.mouse.up();
    await page.told(OPEN);
  }],
  ['the right button that stays down runs the row where it goes up', async (page) => {
    await page.mouse.move(...AT);
    await page.mouse.down({ button: 'right' });
    await page.menu.waitFor();
    await page.moveTo('Move…');
    await page.mouse.up({ button: 'right' });
    await page.told({ heard: ['Move…'] });
  }, { closed: true }],
  ['a right-click on a row does nothing', async (page) => {
    await page.row('Duplicate').click({ button: 'right' });
    await page.told({ open: 1, keyboard: 'Duplicate' });
  }],
  ['a press on a line, or on the space around the rows, does nothing', async (page) => {
    await page.still();
    const line = await page.locator('[role=separator]').filter({ visible: true }).first().boundingBox();
    await page.mouse.click(line.x + 30, line.y);
    const { left, top } = await page.box();
    await page.mouse.click(left + 3, top + 3);
    await page.told(OPEN);
  }],
  ...['Enter', 'Space'].map((key) => [`${key} runs the lit row once, also when it is pressed twice`, async (page) => {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(key);
    await page.keyboard.press(key);
    await page.told({ heard: ['View / Edit'] });
  }]),
  ['Enter with no lit row does nothing', async (page) => {
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await page.told(OPEN);
  }],
  ['a row that is off does not run, and the menu stays', async (page) => {
    const [x, y] = await page.middle('Off');
    await page.mouse.click(x, y);
    await page.lit();
    await page.told(OPEN);
  }, { more: [{ label: 'Off', disabled: true }] }],
  ['a row that asks first stays open until the second press', async (page) => {
    await page.row('Remove').click();
    await page.told({ open: 1, keyboard: 'Are you sure?' });
    await page.lit();
    assert.equal(await page.row('Are you sure?').evaluate((element) => getComputedStyle(element).color), await page.evaluate(() => {
      const red = Object.assign(document.createElement('i'), { style: 'color: var(--sys-color-danger)' });
      document.body.append(red);
      return getComputedStyle(red).color;
    }), 'red, also under the mouse');
    await page.moveTo('Duplicate');
    await page.row('Are you sure?').click();
    await page.told({ heard: ['Remove'] });
  }, { more: [{ label: 'Remove', confirm: true }] }],
  ['a double-click or an Enter that stays down only asks, and the next press runs it', async (page) => {
    await page.row('Remove').dblclick();
    await page.told({ open: 1, keyboard: 'Are you sure?' });
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('End');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.told({ open: 1, keyboard: 'Are you sure?' });
    await page.keyboard.press('Enter');
    await page.told({ heard: ['Remove'] });
  }, { more: [{ label: 'Remove', confirm: true }] }],
  ['a key that goes to another row cancels the question', async (page) => {
    for (const [key, lit] of [['ArrowUp', 'Archive'], ['Home', 'View / Edit'], ['d', 'Duplicate']]) {
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.told({ open: 1, keyboard: 'Are you sure?' });
      await page.keyboard.press(key);
      await page.lit(lit);
      assert.equal(await page.row('Are you sure?').count(), 0, key);
    }
    await page.told({ open: 1, keyboard: 'Duplicate' });
  }, { more: [{ label: 'Remove', confirm: true }] }],
]));

test('close', steps([
  ['Escape closes it, the keyboard goes back, and the page does not hear the key', async (page) => {
    await page.keyboard.press('Escape');
    await page.told({ keys: [] });
  }],
  ['a press outside closes it and does nothing else', async (page) => {
    await page.mouse.click(...OUTSIDE);
    await page.told();
    await page.mouse.click(...OUTSIDE);
    await page.told({ pressed: ['two'], keyboard: 'two' });
  }],
  ['the same for a press that stays down and moves', async (page) => {
    await page.mouse.move(...OUTSIDE);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(OUTSIDE[0] + 20, OUTSIDE[1], { steps: 3 });
    await page.mouse.up();
    await page.told();
    await page.keyboard.press('Enter');
    await page.told({ pressed: ['one'] });
  }],
  ['after a row that opens a dialog, the keyboard is in the dialog', async (page) => {
    await page.row('Add Subtask').click();
    await page.told({ heard: ['Add Subtask'], keyboard: 'dialog' });
  }],
  ['it goes back into its corner, and the page works before it is gone', async (page) => {
    await page.still();
    await page.hold(() => page.keyboard.press('Escape'));
    assert.deepEqual(await page.motion('end'), [...CLOSES, ...AWAY, 'left top']);
    assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.querySelectorAll('[inert]:not([role=menu])').length]), ['one', 0]);
    await page.go();
    await page.told();
  }],
  ['once it fades, it does not show again before it is gone', async (page) => {
    await page.still();
    await page.evaluate(() => {
      window.shown = [];
      const look = () => {
        const menu = document.querySelector('[role=menu]');
        if (!menu) return;
        window.shown.push(Number(getComputedStyle(menu).opacity));
        requestAnimationFrame(look);
      };
      look();
    });
    await page.keyboard.press('Escape');
    await page.menu.waitFor({ state: 'detached' });
    const shown = await page.evaluate(() => window.shown);
    assert.deepEqual(shown, shown.toSorted((one, next) => next - one));
  }],
  ['a right-click at the same place while it goes out opens it again', async (page) => {
    await page.still();
    await page.hold(() => page.keyboard.press('Escape'));
    await page.rightClick(AT);
    await page.told(OPEN);
    await page.keyboard.press('ArrowDown');
    await page.told({ open: 1, keyboard: 'View / Edit' });
  }],
  ['a row can take the menu away itself', async (page) => {
    await page.row('Leave').click();
    await page.told({ heard: ['Leave'] });
  }, { more: [{ label: 'Leave' }] }],
  ['after a row that gives the keyboard to a field, it stays there', async (page) => {
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.told({ heard: ['Rename'], keyboard: 'field' });
  }, { more: [{ label: 'Rename' }] }],
  ['the app takes it away, and the page works again', async (page) => {
    await page.evaluate(() => window.takeMenu());
    await page.told();
    await page.mouse.click(...OUTSIDE);
    await page.told({ pressed: ['two'], keyboard: 'two' });
  }],
  ['the mouse that leaves does not close it, and no row is lit', async (page) => {
    await page.moveTo('Duplicate');
    await page.lit('Duplicate');
    await page.mouse.move(...OUTSIDE);
    await page.lit();
    await page.told(OPEN);
  }],
]));

const keys = async (page, pairs) => {
  for (const [key, row] of pairs) {
    await page.keyboard.press(key);
    await page.told({ open: 1, keyboard: row });
    await page.lit(...(row === 'Task actions' ? [] : [row]));
  }
};
test('keyboard', steps([
  ['the arrows move one row, and stop at the first and the last', (page) => keys(page, [
    ['ArrowDown', 'View / Edit'], ['ArrowDown', 'Add Subtask'], ['ArrowUp', 'View / Edit'], ['ArrowUp', 'View / Edit'],
    ['End', 'Archive'], ['ArrowDown', 'Archive'], ['Home', 'View / Edit'], ['PageDown', 'Archive'], ['PageUp', 'View / Edit'],
  ])],
  ['with no lit row, the arrow up goes to the last one', (page) => keys(page, [['ArrowUp', 'Archive']])],
  ['Tab and the arrows to the side do nothing', (page) => keys(page, [
    ...['Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight'].map((key) => [key, 'Task actions']),
    ['ArrowDown', 'View / Edit'],
    ...['Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight'].map((key) => [key, 'View / Edit']),
  ])],
  ['a row that is off is passed by', (page) => keys(page, [['End', 'Last'], ['ArrowUp', 'Archive'], ['ArrowDown', 'Last']]),
    { more: [{ label: 'Off', disabled: true }, { label: 'Last' }] }],
  ['the same letter again goes to the next row that starts with it', (page) => keys(page, [
    ['a', 'Add Subtask'], ['a', 'Add to Cycle…'], ['a', 'Archive'], ['a', 'Add Subtask'],
  ])],
  ['letters that come fast are one word, and a space in it runs nothing', async (page) => {
    await page.keyboard.type('add t');
    await page.told({ open: 1, keyboard: 'Add to Cycle…' });
    await page.waitForTimeout(1100);
    await keys(page, [['d', 'Duplicate']]);
  }],
  ['letters that no row starts with move nothing', (page) => keys(page, [['ArrowDown', 'View / Edit'], ['z', 'View / Edit']])],
  ['keys that the browser uses are not taken', async (page) => {
    await page.keyboard.press('Control+d');
    await page.told(OPEN);
  }],
  ['only one row is lit when the keyboard moves away from the mouse, and a click there still runs that row', async (page) => {
    await page.moveTo('Duplicate');
    await page.lit('Duplicate');
    await keys(page, [['ArrowUp', 'Promote to Module'], ['ArrowUp', 'Add to Cycle…']]);
    await page.mouse.down();
    await page.mouse.up();
    await page.told({ heard: ['Duplicate'] });
  }],
  ['the row under a mouse that rests goes dark with the key press, and stays dark', async (page) => {
    await page.moveTo('Duplicate');
    await page.lit('Duplicate');
    const frames = page.evaluate(() => new Promise((done) => {
      window.addEventListener('keydown', () => {
        const seen = [];
        const look = () => {
          seen.push(window.litRows().join());
          if (seen.length < 30) requestAnimationFrame(look); else done(seen);
        };
        requestAnimationFrame(look);
      }, { capture: true, once: true });
    }));
    await page.evaluate(() => 0);
    await page.keyboard.press('ArrowDown');
    assert.deepEqual([...new Set(await frames)], ['Move…']);
  }],
  ['the arrows go on from the row under the mouse', async (page) => {
    await page.moveTo('Duplicate');
    await page.lit('Duplicate');
    await keys(page, [['ArrowDown', 'Move…']]);
    await page.moveTo('Add Subtask');
    await page.lit('Add Subtask');
    await page.told({ open: 1, keyboard: 'Add Subtask' });
  }],
]));

test('row', steps([
  ['the words and the picture are cream at rest and blue when lit, also while the mouse is down, and the words stay small', async (page) => {
    const look = () => page.row('View / Edit').evaluate((element) => {
      const { color, fontSize, lineHeight } = getComputedStyle(element);
      return [color, getComputedStyle(element.querySelector('svg')).stroke, fontSize, lineHeight];
    });
    const [cream, blue] = ['rgb(237, 227, 207)', 'rgb(119, 156, 255)'].map((ink) => [ink, ink, '13px', '19.5px']);
    assert.deepEqual(await look(), cream);
    await page.keyboard.press('ArrowDown');
    await page.lit('View / Edit');
    assert.deepEqual(await look(), blue, 'the keyboard');
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await look(), cream, 'the keyboard left');
    await page.moveTo('View / Edit');
    await page.lit('View / Edit');
    assert.deepEqual(await look(), blue, 'the mouse');
    await page.mouse.down();
    assert.deepEqual(await look(), blue, 'the mouse is down');
  }],
]));
