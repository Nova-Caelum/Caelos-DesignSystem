# Rehearse a paired guide comparison offline

**Daniel reviewed:** no

Run `node --test --test-timeout=120000 tests/guide/trial*.check.mjs` in the checkout with the locked runtimes from [README.md](README.md). No provider, credentials or network are used. The tests use synthetic scores and prices. Actual spend is zero.

- [trial.check.mjs](trial.check.mjs) runs with Node alone. Its first pair prints a report. Both replies claim success. The wrong owner earns no credit, leaving one verified success and 36 simulated microdollars in costs.
- [trial-native.check.mjs](trial-native.check.mjs) exercises the real Pi and Pydantic AI adapters with one mock request apiece. The first boundary probe at `8986cfd` had a two-attempt, 120-second ceiling and a deliberately incorrect upstream. The first attempt blocked before scoring. A valid pair charges 432 simulated microdollars. Another pair fails twice at that same cost and earns zero successes.
- [trial-ledger.check.mjs](trial-ledger.check.mjs) starts two competing processes and kills the winner at mock dispatch. With process-local fixtures both processes reached dispatch. With the shared ledger a single 456-microdollar hold survives restart, and replay makes zero calls. Another test consumes the entire 1,536-microdollar ceiling with two failed receipts.

These tests demonstrate accounting and control flow. The test author supplied the expected answers. No adapter quality conclusions follow.

## Reuse the manifest

Import [trial-plan.mjs](trial-plan.mjs). Use `compare(manifest, replay, score)` for fixture IDs and simulated billing, or `comparePinned(manifest, io)` for injected callbacks at the native provider boundary. The guide CLI keeps its scripted path. Retain the exact manifest, runtime locks, callback revisions and report together. Digests are SHA-256 over UTF-8 `JSON.stringify` in insertion order.

1. Establish the scripts and scripted adapter baselines. Pair the two adapters on one model before changing models on a fixed adapter. The arms share the same route, policy, cases, tools and caps.
2. Specify positive integer microdollars per token. Reject incompatible pricing schemes. Attempts, spend and wall time apply to the batch. Preflight checks every input ceiling plus maximum output at each model's rates against the batch ceiling. Context, tokens and output apply per attempt. Allow one request, zero retries, zero fallbacks and zero auxiliary calls.
3. For offline replay supply `replay(request, signal)`. Return the actual adapter, model, route, tool names, counters, simulated spend, status and result. For native trials use the callbacks below.
4. Supply an independent `score(id, result)` for both modes. Count wrong owners, missed actions, recoveries and human decisions. Wrong owners and missed actions veto credit. A priced failure supplies a null result and cannot earn credit.

## Durable local rehearsal

Use [trial-ledger.mjs](trial-ledger.mjs) with one SQLite file in a private, owner-only directory on a local POSIX filesystem. The tests keep their files under the ignored `node_modules/.cache/guide-evidence` directory. Keep any persistent ledger outside dependency directories. Node 22 marks SQLite experimental.

1. Call `createTrial(file, manifest)` once. Initialization pins the validated manifest and integer ceiling. Existing files are refused. Every process must use the same file and manifest.
2. Call `await compareDurable(file, manifest, { route, measure, transport }, score)` with the route independently pinned by the caller. Supply the scorer separately from the transport. The public owner case compares a separately supplied answer with the returned owner and ignores self-reported success. The callbacks share a process and must be trusted.
3. Inspect `trialBalance(file, manifest)` after interruption. The report's top-level spend covers that invocation. Its `balance` covers the batch. `spentMicros` counts settled costs only. When `pendingRequestId` is present, treat actual cost as unknown and reconcile that request externally. No dispatch can proceed while the maximum charge remains held, regardless of `availableMicros`.

Each reservation uses a serialized SQLite write transaction and full synchronization before dispatch. Each request ID is unique. Only a validated receipt settles a hold, including a priced failure. Expiry, a lost receipt or an interruption never releases it. Restarting a partially processed pair blocks on the original request. No automatic retry, release or file recreation occurs.

This local ledger cannot detect replacement with an earlier copy or a second ledger at another path. Keep the file under trusted custody. A missing or damaged file requires reconciliation. The rehearsal grants no spending authority.

## Injected boundary

The included implementation supplies only mocks. The manifest flags and hashes grant no authority. Reject subscription routes, including `qwen_cloud`. A trusted external custodian must independently verify data permission, batch authorization, exact model and upstream, tools, pricing, baselines and approved budget against a previously registered manifest. Do not trust model output for any of these decisions.

Each attempt starts a fresh conversation. Each adapter exposes its complete native input once and accepts one text answer. Tools are declarations only. The adapter limits are 1 MiB of native input, 256 KiB of reply and 30 seconds or the remaining batch duration, whichever expires first.

- `io.measure(request, signal)` must locally count the exact billable input including provider framing. Over-ceiling input blocks reservation.
- `io.reserve(reservation, signal)` must atomically hold the maximum cost against a durable cumulative ceiling and refuse repeated request IDs across restarts. The request ID binds the manifest, arm index and case. The reservation also binds the native input digest, route, model and limits. The returned metered batch grant must match the plan, reservation and maximum spend and remain valid through the request deadline.
- `io.transport(request, signal)` must enforce the reservation, exact upstream, one request and caps at dispatch. Return an authoritative usage receipt including text for success or null for failure. Transport must perform no tool execution. Reject any route, usage or rate mismatch.
- `io.settle(usage, signal)` must record the actual cost including failures and confirm the reservation and receipt digests before scoring. Keep unresolved holds for reconciliation. Never auto-retry an uncertain request.
- `io.score` receives only the case ID and text or null. Keep scoring evidence separate from provider inputs.

A preflight rejection makes zero calls. A non-null `blocked` stops the batch and disqualifies it for comparison. Unknown observations stay null. Cost per verified success includes failures and is null with zero successes or unknown spend. Latency sums each attempt through receipt validation or failure, rounded up to milliseconds and excluding scoring. Callbacks must honor cancellation because a local timer cannot stop arbitrary external work.
