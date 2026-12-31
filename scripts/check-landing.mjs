#!/usr/bin/env node
// A card that a person adds lands by the rules of a card that the engine drafts. The engine's own functions decide, and
// this check asks them about recipes/. It refuses, in each card:
//   no platform, because then nothing of it is tested    catalog-platform.mjs: serves
//   a value that CSS does not have                       draft-check.mjs: wrongValues, in a real browser
// in each card and each shared look:
//   a design value written by hand that is not on the   draft-check.mjs: writtenByHand
//   list written-by-hand of recipes/allowed.yaml
// and in a card that the base does not have:
//   an id that is not good for a new component           card-needs.mjs: wrongNewId
//   a new component without Daniel's yes                 card-needs.mjs: lacksYes
//   a tier that is not the one of its id, or no draft    draft-check.mjs: wrongTop, card-needs.mjs: tierOf
// The candidate is read as data: no code of it runs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cardAudit } from '../atelier-engine/lib/card-audit.mjs';
import { knownComponents, lacksYes, tierOf, wrongNewId } from '../atelier-engine/lib/card-needs.mjs';
import { serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { openBrowser, sheetOf, writtenByHand, wrongTop, wrongValues } from '../atelier-engine/lib/draft-check.mjs';
import { loadCatalog, loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import { readCatalog } from '../atelier-engine/steps/openeasel-template.mjs';
import { missing, parseAllowances } from '../atelier-engine/card-format/base.mjs';
import { checkFormat, findingLine, readFacts } from '../atelier-engine/card-format/index.mjs';
import { allowancesFile } from '../atelier-engine/lib/catalog-files.mjs';
import { baseTree, candidateFiles, createContext, guardBaseNone, options, readCandidateJson, treeFiles } from '../atelier-engine/lib/git-candidate.mjs';

// Some folders of the repository at `tree`, as files in a temporary folder that `read` gets.
export function withTree(tree, folders, context, read) {
  const folder = mkdtempSync(path.join(tmpdir(), 'design-at-'));
  try {
    const there = folders.filter((name) => treeFiles(tree, name, context).size);
    // Through a file: tar can stop before the end of a pipe, and then the write fails with EPIPE.
    const archive = path.join(folder, 'base.tar');
    execFileSync('git', ['-C', context.gitRoot, 'archive', '--format=tar', `--output=${archive}`, tree, '--', ...there]);
    execFileSync('tar', ['-xf', archive, '-C', folder]);
    return read(folder);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

export async function checkLanding(values) {
  guardBaseNone(values);
  const context = createContext(values);
  if (!candidateFiles(context, 'recipes').length) return { errors: [], cards: 0, sheets: 0 };
  const folder = path.join(context.candidate, 'recipes');
  const catalog = loadCatalog(path.join(context.candidate, 'token_catalog'));
  const recipes = loadRecipes(folder, { catalog });
  const findings = checkFormat(folder, { catalog });
  // What only the reader cannot read is refused too: nothing below would see that file.
  if (findings.length || recipes.problems.length) {
    const lines = findings.length ? findings.map(findingLine) : recipes.problems.map(({ file, message }) => `recipes/${file}: ${message}`);
    throw new Error(`the card check refuses a card or the catalog. Run npm run check:recipe-cards, and correct what it names:\n${lines.join('\n')}`);
  }
  const errors = [];
  const say = (id, message, next) => errors.push(`recipes/${recipes.files.get(id)}: ${message}. ${next}.`);

  // The first commit of a repository has nothing to compare with.
  if (values.base !== 'none') {
    // What the design system has at the base: its cards, its shared looks and its catalog entries.
    const design = withTree(baseTree(values.base, context), ['recipes', 'token_catalog'], context, knownComponents);
    const allowances = candidateFiles(context, allowancesFile).length ? parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile) : [];
    for (const [id, card] of recipes.cards) {
      if (design.cards.has(id)) continue;
      const wrongId = wrongNewId(id, design);
      if (wrongId) {
        say(id, `${id} is no id for a new component: ${wrongId}`, 'Give it an id with three parts that starts with a family of the design system, such as patterns.shared.<name>');
      } else if (lacksYes(id, design, allowances)) {
        say(id, `${id} is new to the design system, and it has no yes from Daniel`, `Ask him. Then add his answer to ${allowancesFile}: ` +
          `{ "component": "${id}", "words": "<what Daniel said>", "date": "YYYY-MM-DD" }`);
      }
      // A wrong id says no tier.
      for (const { message, next } of wrongTop(card, { lifecycle: 'draft', ...(!wrongId && { tier: tierOf(id) }) })) say(id, message, next);
    }
  }

  const { byHand } = readFacts(folder);
  for (const id of new Set([...recipes.lib.keys(), ...byHand.keys()])) {
    // One file can hold many shared looks, so a line of a look starts with its name.
    const lines = [...writtenByHand(recipes.lib.get(id) ?? {}, recipes.cards.has(id) ? [] : [id])];
    const listed = byHand.get(id) ?? [];
    for (const line of missing(lines, listed)) {
      say(id, `${line} is written by hand`, 'Link the catalog value that says the same. When there is none, name the missing value to Daniel');
    }
    for (const line of missing(listed, lines)) {
      errors.push(`recipes/allowed.yaml: "written-by-hand" names a line that ${id} does not have: ${line}. Take the entry out, or correct it.`);
    }
  }

  const audit = cardAudit({ root: context.candidate, catalog: readCatalog(context.candidate) });
  const sheets = [];
  for (const [id, card] of recipes.cards) {
    const platforms = ['desktop', 'mobile'].filter((name) => serves(card.platform, name));
    if (!platforms.length) say(id, `platform is ${card.platform}, so nothing of the card is tested`, 'Write platform: desktop, mobile or shared');
    for (const platform of platforms) {
      let sheet;
      try {
        sheet = sheetOf(card, { recipes, platform, audit });
      } catch (error) {
        sheet = { reasons: [error.message] };
      }
      if (!sheet.reasons) sheets.push(sheet);
      else for (const reason of sheet.reasons) say(id, `it cannot be written for ${platform}, so its CSS values are not tested: ${reason.replace(/\.$/, '')}`, 'Correct the card');
    }
  }
  const tokens = readFileSync(path.join(context.candidate, 'generated/tokens.css'), 'utf8');
  const browser = await openBrowser().catch((error) => {
    throw new Error('no browser starts here, and only a browser knows the values of CSS. Run npx playwright install chromium, ' +
      `then run this check again. ${error.message.split('\n')[0]}`);
  });
  try {
    for (const { id, message, next } of await wrongValues(browser, sheets, tokens)) say(id, message, next);
  } finally { await browser.close(); }
  return { errors, cards: recipes.cards.size, sheets: sheets.length };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const { errors, cards, sheets } = await checkLanding(options(process.argv.slice(2), ['--base', '--candidate', '--git-root']));
    for (const error of errors) console.error(error);
    if (errors.length) process.exitCode = 1;
    else if (!cards) console.log('check:landing: there is no recipe card here.');
    else console.log(`check:landing: ${cards} cards keep the rules that a drafted card has to keep; ${sheets} style sheets tested in a browser.`);
  } catch (error) {
    console.error(`check:landing: ${error.message}`);
    process.exitCode = 1;
  }
}
