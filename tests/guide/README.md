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
