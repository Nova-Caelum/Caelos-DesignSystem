# OpenEasel guide recovery

Use Node 22.23.1 on a POSIX host with Python 3.11 or 3.12. In the design-system checkout, outside the Obsidian vault, install the locked test dependencies.

```sh
npm ci --ignore-scripts
npm ci --ignore-scripts --prefix atelier-engine/adapters/guide-runtime
python3 -m venv .venv
.venv/bin/python -m pip install -r atelier-engine/adapters/guide-runtime/requirements.txt
node --test tests/guide/*.check.mjs
```

The two offline adapters use real native message histories. Both use deterministic text responses, zero paid requests, no remote transports and no executable model tools. The controller evaluates a single JSON proposal per response. Only the job-local draft database can receive a write. SQLite and mock timers are experimental in Node 22. The Python worker starts once per request. The Pi library runs in process.

Run `node atelier-engine/cli.mjs guide --job <existing-private-job-directory>` with a JSON object containing `job` and `command` on stdin. See the public fixture and commands in [continuity.check.mjs](continuity.check.mjs). Start once per directory, retain the same job bytes and pass the returned sequence with each mutation. Use status to read the current sequence and decision ID. Answer only that decision. Resume a pending draft write with its current sequence. The scripted limits use byte-based reservations with fixed metadata allowances, independent of any live tokenizer. Wall time includes pauses. Never retry an uncertain request automatically.

The test prints two trial directories per adapter. Each contains an external observations.jsonl with native inputs at the scripted provider, guide/guide.sqlite checkpoints and an independent guide/draft.sqlite target. Compare histories exactly across a restart. Across fresh runs exclude only runtime clocks, durations and native conversation and run identifiers. The test interrupts real child processes after a question and between the draft commit and checkpoint. A trigger forbids even an attempted second insert.

This exercises one ownership investigation. It provides neither authenticated human sign-off nor a live model evaluation. Use trusted private local storage. Checksums detect accidental damage and do not authenticate malicious changes or a coordinated rollback of all files.

## Paired comparison and local improvement

Run `node --test tests/guide/evaluation.check.mjs` for the scripts-first experiment. Its two synthetic decisions use one ambiguous matcher input. The baseline has no authority to choose either owner, so a hold is safe. Each library receives the same recommendation and one correction across the two cases. The external SQLite draft provides the outcome. This tests the contribution of a confirmed answer and restartable execution. No model chose an owner. The printed directory contains the plan and per-attempt results. Zero successes give an undefined unit cost (JSON null).

Use `--job <existing private folder>` with match, inventory, extract, convert, lint or generate for job-local diagnostics. Guide mutations record observations automatically. A restored guide or investigation status reconciles the local observation index from the saved checkpoint without advancing the conversation or replaying a request. A failed scoped check blocks signing that candidate even after another clean result. Retry an incomplete check with the same operation before asking for a decision. Its earlier gap stays in the local record. Without a job, standalone operations remain read-only. Run `node atelier-engine/cli.mjs improve --job <folder>` with a JSON array on stdin to add confirmed observations or [] to inspect the summary. Each observation names a kind, owner, cause, SHA-256 version and local evidence. See openeasel-improve.mjs for the finite vocabulary. The private database can contain source. Never transfer it to another job. Expensive success here means at least 80% of the scripted cumulative allowance was reserved. One rejected attempt counts as excess over a first-try success. Repeated identical observations are idempotent. Unrecognized patterns need triage. The contradictory sRGB pattern generates a synthetic failing case, valid control and proposed rule.

The released synthetic evaluation under tests/fixtures/openeasel-review is now a regression set. Keep it out of future blind trials. Its Ed25519 receipt covers the raw paired report. The reviewer key fingerprint is pinned separately. For exact replay, use an isolated baseline checkout at 9e99d8864a24f62295190c2d3a4006a43091c70a and the candidate checkout from this change with identical locked dependencies. After verifying the candidate's actual head and successful required checks, save its `gh pr view <number> --json statusCheckRollup --jq '.statusCheckRollup'` result and run

```sh
node tests/guide/rehearse.mjs /absolute/baseline /absolute/checks.json /absolute/private-output
```

This trusted operator supplies the CI receipt separately. Rehearsal has no release capability. It loads the actual two pinned modules, rejects changed evidence, saves a failing mutant, activates only the signed candidate in a private local ledger and simulates a regression for rollback. A pre-existing run retains its old rule, the reviewed run keeps the candidate after rollback and a fresh run inherits the prior rule. Retain the printed tip externally to detect complete history replacement. For an interrupted or damaged ledger, hold for reconciliation. Never apply this receipt as a catalog approval.
