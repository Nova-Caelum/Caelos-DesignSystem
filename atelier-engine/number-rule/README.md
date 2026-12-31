# The number rule

A recipe card holds links, not typed numbers. This folder decides what happens to a number that is typed on a card, by Daniel's rule of 2026-12-27: near a token, the card links it. A little further away, the number becomes a new token. Far away, it becomes a draft that he signs.

- `jobs.yaml`: the two limits and the groups, as data. A changed line changes the decision with no change of code.
- `rule.mjs`: the rule. One number in, one decision out. It reads and writes no file.
- `worker.mjs`: the command `npm run numbers`.
- `guard.mjs`: the check `npm run check:numbers`. It refuses a number that went around the rule.
- `token_catalog/new-values.json`: the log.

## In the engine

The engine uses the same worker in the six workflows that have a Generate step. The draft check (`atelier-engine/lib/draft-check.mjs`) places the numbers of a card on a copy of the recipes and the catalog, so it changes nothing in the checkout.

- `link` and `add` do not hold a card back. Generate writes the card, the new tokens and their log lines in the one commit of the job. In the log, `agent` is `atelier-engine` and `session` is the id of the job.
- `open`, `draft` and `wait` need Daniel's yes. The card stays in the `drafts/` of the job with the number as it was typed, and its reason gives the commands to run.
- A number that stops is a `RAW` line: the model corrects it, or the card stays a draft.

`cards-report.md` of the job lists each new token and each number that took a near value.

The step `faithful-copy` compares the built screen with the source screen. A difference that is exactly a near value of this rule stops nothing: it is accepted, with the rule as its reason. The step asks the rule again for that, and looks at the card: what the files of the job say about a token or a distance does not count. Every other difference is a question for a person, and it names the near values of the card.

## The decision

A field takes the groups of its line in `recipes/scopes.yaml`. A slot of a shape takes the groups of its line in `recipes/shapes.yaml`.

**Some numbers stop.** They stay typed, and `check:typed-values` keeps the merge blocked. The first reason that fits counts:

1. `needs-shape`: it is not one single number, or it is a share of a size in a CSS field, such as `width: 50%`. Write the shape first, then run the command again.
2. `shadow`: a number of `box-shadow` or `text-shadow`. A person names a shadow.
3. `negative`: the number is below zero.
4. `unit`: no group of the place takes the unit, such as `rem`, or the unit is missing. Seconds become `ms`, and `%` becomes a share where the group stores a share. A `0` with no unit is zero in every unit and never stops here.
5. `no-job`: the place takes no number. A number with a unit stops at 4 there.

**The distance** is `|number - token| / |number| x 100`. For a 0, only a token that is 0 counts.

**The tokens that count** are those of all groups of the place, in the stored unit. A token is approved when its status is `canon` and its lifecycle is not `draft`. A card for both platforms is measured from the tokens of every platform. A card for one platform is measured from its own tokens and the shared ones, and after them from a token of the other platform with exactly the same number.

**The nearest token decides.** Of two that are as near, a text size takes the larger one and everything else the smaller one. When two tokens hold the same number, the one that serves the card goes first, then the first group of the place, then the order of the file.

The first step that fits decides:

1. An approved token is up to 10% away: `link`. When the card needs it on a platform that it does not serve: `open`. When it does not say its platform, the number stops: `blank-platform`.
2. A token that waits for his yes is up to 10% away: `wait`.
3. The values of the group have words for names (font weight, layer, letter spacing, word spacing): the number stops, `named-group`.
4. The nearest token that Daniel stands behind is up to 25% away: `add`.
5. Everything else: `draft`.

Daniel stands behind an approved token, except one that the rule added and that he did not approve since then. So no row of small steps goes past the 25%. An opened token counts for its old platform until his yes is in the log.

A new token goes into the first group of the place that takes the unit and may get tokens. Its name is the start from `jobs.yaml` and the number: `px-16`, `px-19-5`, `fraction-0-23`, `ms-180`.

## The command

```
npm run numbers -- --card <id> --agent <name> --session <id> [--json] [--candidate <checkout>] [--date YYYY-MM-DD]
npm run numbers -- --card <id> --line <n> --words-file <file> --agent <name> --session <id>
npm run numbers -- --approve <token> [--platform shared] --words-file <file> --agent <name> --session <id>
```

1. The first form places every typed number of a card, in the order of the file.
2. The second form is for one number that Daniel wants exactly. No near token takes its place, and the token is approved in his words.
3. The third form logs his yes on a draft, on an opened token, or on a token that he opens to both platforms.

Only the session that speaks to Daniel runs the second and the third form. This repository is public, so the words file holds only his sentence about this value, letter for letter, and never his whole message.

What each decision writes:

- `link`: the link on the card.
- `open`: the link, the token becomes `shared`, and one line in the log.
- `add`: the link, a new approved token, and one line in the log.
- `draft`: the link, a new draft token, and one line in the log.
- `wait`: the link to the draft that is there.
- `stop`: nothing.

A card with a link to a draft does not build until he approves the token. A card in `token_catalog/cards-not-built.json` is not built at all, so there the build does not refuse the draft. A card with `lifecycle: promoted` is refused. After a refusal or a fault the exit code is 1 and no file changed. The command never commits. After it, run `npm run build:all`.

## The log

`token_catalog/new-values.json` is a list that only grows at its end. Each line has `date`, `decision` (`add`, `draft`, `open` or `approve`), `token`, `value`, `platform`, `from`, `nearest`, `distance`, `card`, `field`, `typed`, `agent` and `session`.

- `from` is the old platform, in a line that opens a token. In other lines it is null.
- An `approve` line also has `words`, Daniel's sentence about this value. No other line has words. Made without a card, its `card`, `field`, `typed`, `nearest` and `distance` are null.

## The check

```
npm run check:numbers -- [--base <ref>] [--candidate <checkout>] [--git-root <repository>] [--json]
```

`npm run check:catalog` runs it, and GitHub needs that for a merge. It reads the pull request as data and runs no code of it. The rule, `jobs.yaml` and the check are those of its own checkout, so on GitHub main judges a pull request. The catalog, the cards, the log, `scopes.yaml` and `shapes.yaml` are those of the pull request.

It judges only what differs from the base. It runs the rule again for each new line of the log, in the order of the log, on the foundation of the base with the lines before it put in. Each refusal has a code, a file, a line, a sentence and a next step:

- `no-log-line`: a number of the foundation is new, or its value, unit, platform or status is another one, and no new line of the log is about it. A number that is written as text, or inside another token, counts too.
- `log-differs`: a new line says something else than the catalog or the rule: the value, the name, the platform, the status, the nearest token or the distance.
- `near-token`: a new token without Daniel's words, where the card has to use the token that is there.
- `too-far`: a new approved token without his words, where the rule makes a draft.
- `not-signed`: an old token that changed, or a token that was opened, without his words.
- `log-changed`: an old line of the log is changed, moved or gone.
- `bad-line`: a new line has a missing or a wrong field, or it is about a token that this change does not touch. Only an `approve` line may be about a token that stays as it is.
- `waiting-link`: a new link to a number that waits for his yes, in a card or in another catalog file, also through a token above it.
- `wrong-platform`: a new link from a card to a token of the foundation that does not serve every platform of the card.

A link is new when the base does not have it. On a card that is the same link on the same card, for the same platform of the card. In every other file (the catalog, the looks, the pieces, the default values) it is the same link at the same place, so a token that links a draft and gets a new name is refused too.

Exit 0 with one line that names the tokens that wait, or exit 1. With `--json` it prints `{ "refusals": [{ "code", "file", "line", "token", "say", "next" }], "waiting": ["<token>"] }`. When it cannot read something, `error` has the reason and the exit code is 1.

## Limits

- An agent types the words file. No check can know who typed it, or that it holds one sentence and not the whole message.
- The check does not compare a line of the log with the card that it names.
- A token that is taken out needs no line. In the next pull request no number is measured from it.
- Colours are not in the rule.
