#!/usr/bin/env node
// A card that a person adds lands by the rules of a card that the engine drafts. The engine's own functions decide, and
// this check asks them about every card in recipes/:
//   a value that CSS does not have       draft-check.mjs: wrongValues, in a real browser
//   a design value written by hand       draft-check.mjs: writtenByHand, for the lines that the base does not have
//   a new component without Daniel's yes card-needs.mjs: lacksYes, against what the base has
// The candidate is read as data: no code of it runs.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cardAudit } from '../atelier-engine/lib/card-audit.mjs';
import { knownComponents, lacksYes } from '../atelier-engine/lib/card-needs.mjs';
import { serves } from '../atelier-engine/lib/catalog-platform.mjs';
import { openBrowser, sheetOf, writtenByHand, wrongValues } from '../atelier-engine/lib/draft-check.mjs';
import { loadRecipes } from '../atelier-engine/lib/recipe.mjs';
import { readCatalog } from '../atelier-engine/steps/openeasel-template.mjs';
import { allowancesFile, candidateFiles, parseAllowances } from './check-cards.mjs';
import { baseTree, createContext, guardBaseNone, options, readCandidateJson, treeFiles } from './check-recipes.mjs';

// What the design system has at the base: its cards and its catalog entries.
function designAt(tree, context) {
  const folder = mkdtempSync(path.join(tmpdir(), 'check-landing-'));
  try {
    const there = ['recipes', 'token_catalog'].filter((name) => treeFiles(tree, name, context).size);
    const files = execFileSync('git', ['-C', context.gitRoot, 'archive', '--format=tar', tree, '--', ...there], { maxBuffer: 64 * 1024 * 1024 });
    execFileSync('tar', ['-x', '-C', folder], { input: files });
    return knownComponents(folder);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

// The lines of `now` that `before` does not have. The same line twice counts twice.
function gained(now, before) {
  const left = [...before];
  return now.filter((line) => {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

export async function checkLanding(values) {
  guardBaseNone(values);
  const context = createContext(values);
  if (!candidateFiles(context, 'recipes').length) return { errors: [], cards: 0, sheets: 0 };
  const recipes = loadRecipes(path.join(context.candidate, 'recipes'));
  if (recipes.problems.length) throw new Error('a card or the catalog cannot be read. Run npm run check:cards, and correct what it names');
  const errors = [];
  const say = (id, message, next) => errors.push(`recipes/${id}.yaml: ${message}. ${next}.`);

  // The first commit of a repository has nothing to compare with.
  if (values.base !== 'none') {
    const design = designAt(baseTree(values.base, context), context);
    const allowances = candidateFiles(context, allowancesFile).length ? parseAllowances(readCandidateJson(allowancesFile, context), allowancesFile) : [];
    for (const [id, card] of recipes.cards) {
      if (lacksYes(id, design, allowances)) {
        say(id, `${id} is new to the design system, and it has no yes from Daniel`, `Ask him. Then add his answer to ${allowancesFile}: ` +
          `{ "component": "${id}", "words": "<what Daniel said>", "date": "YYYY-MM-DD" }`);
      }
      for (const line of gained([...writtenByHand(card)], writtenByHand(design.cards.get(id) ?? {}))) {
        say(id, `${line} is written by hand`, 'Link the catalog value that says the same. When there is none, name the missing value to Daniel');
      }
    }
  }

  const audit = cardAudit({ root: context.candidate, catalog: readCatalog(context.candidate) });
  const sheets = [];
  for (const [id, card] of recipes.cards) {
    for (const platform of ['desktop', 'mobile'].filter((name) => serves(card.platform, name))) {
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
