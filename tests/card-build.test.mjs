// npm run build:components on the recipe cards: every card, for each platform that it serves, or the build stops.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { generateComponent } from '../atelier-engine/steps/openeasel-template.mjs';
import { audit, cardNamed, catalog, diagnostics, NOTICE_LINE, recipes, root } from './helpers/written-cards.mjs';

const LIST = 'token_catalog/cards-not-built.json';
const PLATFORMS = ['desktop', 'mobile'];
const listed = JSON.parse(readFileSync(path.join(root, LIST), 'utf8'));
const pairs = [...recipes.cards.values()].flatMap(({ id, platform }) => PLATFORMS.filter((one) => serves(platform, one)).map((one) => `${one} ${id}`)).sort();
const name = ({ platform, card }) => `${platform} ${card}`;

// A copy of what the build reads, in which a test may change a card, a value or the list.
function checkout(t) {
  const work = mkdtempSync(path.join(tmpdir(), 'caelos-card-build-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  for (const folder of ['recipes', 'token_catalog', 'tests/behavior', 'src/behavior']) cpSync(path.join(root, folder), path.join(work, folder), { recursive: true });
  symlinkSync(path.join(root, 'assets'), path.join(work, 'assets'), 'dir');
  mkdirSync(path.join(work, 'templates'));
  const file = (at) => path.join(work, at);
  return {
    file,
    list: (change) => writeFileSync(file(LIST), JSON.stringify(change(structuredClone(listed)))),
    build: () => {
      const result = spawnSync(process.execPath, [path.join(root, 'scripts/generate-components.mjs'), '--job', 'test'], { cwd: work, encoding: 'utf8' });
      return { ...result, said: result.status ? undefined : JSON.parse(result.stdout) };
    },
    // Every file below generated/components, with its text.
    output: () => {
      const folder = file('generated/components');
      if (!existsSync(folder)) return {};
      return Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name)).sort().map((at) => [path.relative(folder, at), readFileSync(at, 'utf8')]));
    },
  };
}

test('every card is built for each platform that it serves, or it is on the list with a reason', (t) => {
  const work = checkout(t);
  const { status, stderr, said } = work.build();
  assert.equal(status, 0, stderr);
  assert.deepEqual([...said.cards.written, ...said.cards.notBuilt].map(name).sort(), pairs);
  assert.deepEqual(said.cards.notBuilt, listed);
  const output = work.output();
  for (const platform of PLATFORMS) {
    const names = said.cards.written.filter((item) => item.platform === platform).map((item) => item.name).sort();
    const files = Object.keys(output).filter((file) => file.startsWith(`${platform}/`));
    assert.deepEqual(files, [...names.flatMap((one) => [`${platform}/${one}.css`, `${platform}/${one}.tsx`]), `${platform}/index.ts`].sort());
    assert.deepEqual([...output[`${platform}/index.ts`].matchAll(/export \{ (\w+),/g)].map(([, one]) => one), names);
  }
  // What an app imports compiles, on both platforms, also with no card built.
  const files = Object.fromEntries([
    ...Object.entries(output).filter(([file]) => file.includes('/')).map(([file, text]) => [`/generated/components/${file}`, text]),
    ...readdirSync(work.file('src/behavior')).map((file) => [`/src/behavior/${file}`, readFileSync(work.file(`src/behavior/${file}`), 'utf8')]),
  ]);
  files['/use.ts'] = "import * as desktop from './generated/components/desktop';\nimport * as mobile from './generated/components/mobile';\nexport { desktop, mobile };\n";
  assert.deepEqual(diagnostics(files), []);
});

test('the build run twice gives the same files, and takes away a file that no card makes now', (t) => {
  const work = checkout(t);
  assert.equal(work.build().status, 0);
  const first = work.output();
  writeFileSync(work.file('generated/components/desktop/Old.tsx'), 'export const Old = 1;\n');
  assert.equal(work.build().status, 0);
  assert.deepEqual(work.output(), first);
});

test('a refused card that is not on the list stops the build with every reason, and nothing is written', (t) => {
  const work = checkout(t);
  const reasonsOf = ({ card, platform }) => generateComponent(recipes.cards.get(card), { platform, catalog, recipes, audit }).reasons ?? [];
  const taken = listed.find((entry) => reasonsOf(entry).length > 1);
  assert.ok(taken, 'the list has a card with more than one reason');
  work.list((list) => list.filter((entry) => name(entry) !== name(taken)));
  const { status, stderr } = work.build();
  assert.equal(status, 1);
  for (const reason of reasonsOf(taken)) assert.ok(stderr.includes(`${taken.card} on ${taken.platform}: ${reason}`), reason);
  assert.deepEqual(work.output(), {});
});

test('a pair on the list that builds now, or that no card makes, stops the build', (t) => {
  for (const card of ['controls.shared.button', 'controls.shared.no-such-card']) {
    const work = checkout(t);
    work.list((list) => [...list, { card, platform: 'desktop', reason: 'No reason.' }]);
    const { status, stderr } = work.build();
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`${LIST}: ${card} on desktop .*[Tt]ake it off the list`));
    assert.deepEqual(work.output(), {});
  }
});

test('a new card with a new id and accepted values builds with no code change', (t) => {
  const work = checkout(t);
  writeFileSync(work.file(`recipes/${NOTICE_LINE.id}.yaml`), NOTICE_LINE.text);
  const { status, stderr, said } = work.build();
  assert.equal(status, 0, stderr);
  assert.ok(said.cards.written.some(({ card, platform }) => card === NOTICE_LINE.id && platform === 'desktop'));
  const output = work.output();
  assert.match(output['desktop/NoticeLine.tsx'], /^export function NoticeLine\(/m);
  assert.match(output['desktop/index.ts'], /export \{ NoticeLine, type NoticeLineProps \} from '\.\/NoticeLine';/);
  assert.equal(output['mobile/NoticeLine.tsx'], undefined);
});

test('a card that breaks the format stops the build, and names the file', (t) => {
  const work = checkout(t);
  writeFileSync(work.file(`recipes/${NOTICE_LINE.id}.yaml`), `${NOTICE_LINE.text}colour: red\n`);
  const { status, stderr } = work.build();
  assert.equal(status, 1);
  assert.match(stderr, /recipes\/patterns\.shared\.notice-line\.yaml:\d+: "colour" is not a line of a card\./);
  assert.deepEqual(work.output(), {});
});

test('the seam takes a recipe card as it takes the older recipe', () => {
  const built = generateComponent(cardNamed('button'), { platform: 'desktop', catalog, recipes, audit });
  assert.deepEqual([built.name, built.status, Object.keys(built.files)], ['Button', 'clean', ['Button.tsx', 'Button.css']]);
  const refused = generateComponent(cardNamed('button'), { platform: 'mobile', catalog, recipes, audit });
  assert.deepEqual([refused.name, refused.status, refused.files], ['Button', 'refused', undefined]);
});
