# From order to release

## Traffic and discovery

[The entry point](src/index.ts) selects the general Friday worker or the dedicated Wednesday implementation. [Relay](src/mcp/relay.ts) polls Sim Hours, acknowledges each envelope and replies by message ID. [Factory dispatch](src/mcp/front-door.ts) stores the order before queuing generation. Repeated orders reuse the stored record. The Relay worker caps the order response budget at 9.7 seconds. Network latency can still cause missed deadlines.

[Discovery](src/pipeline/discover.ts) reads the world view, tools and available policy pages, then asks the listed people questions. Interview turns are written to `conversations/`. [Mold synthesis](src/pipeline/mold.ts) writes MOLD.json and MOLD.md in the product repository. The mold records rules, defaults, delivery kinds, open questions and change history. Review each decision against the answers and dated policy. A plausible rule can still be wrong.

## Routing and independent checks

[Friday model selection](scripts/friday-profile.mjs) and [routing](src/llm/router.ts) give short discovery turns and optional language extraction to Gemini 2.5 Flash. Gemini 3.1 Flash Lite handles structured synthesis and the iterative code loop. Gemini 3.5 Flash Lite examines the product separately to reduce direct reuse of builder assumptions. The models share a provider. [Results](RESULTS.md) report measured stages and estimated costs.

[The builder](src/pipeline/builder.ts) sees the specification, current candidate and public regressions. It discards truncated responses, compiles and runs unit tests. [The examiner](src/pipeline/examiner.ts) generates checks from requirements outside the product tree. The builder model has no filesystem tool. Generated unit tests run with Node permissions limited to the product for file reads. Holdout execution can read the checks and product. Repair receives failure summaries, which can reveal test details. This separation limits accidental exposure and does not guarantee isolation against malicious generated code.

[The release loop](src/pipeline/orchestrator.ts) checks the rule map, repeats holdouts three times and evaluates planted faults. A surviving early no-op bypass blocks release. Other survivors remain visible in the mutation report. Practice examples run when supplied. Versioned tests, rule maps and mutation reports are stored under `.workdir/holdouts/<product>/<version>/` by default.

## Publication and changeover

[Git publishing](src/pipeline/git-home.ts) uses the [bot](src/pipeline/github.ts) when configured without a remote override. It creates a product repository and issues, names the run and issue in commits and pushes version tags. [The process manager](src/runtime/process-manager.ts) starts the candidate on loopback, checks health and switches the active pointer before announcing the release. The previous process drains after success. Failed announcements restore the pointer. Actions already taken during the announcement cannot be rolled back by switching processes.

[SQLite storage](src/store/db.ts) records deliveries and release metadata. Request replay is scoped by run and product. [The decision cache](src/runtime/decisions.ts) shares concurrent work and saves handled outcomes by product, event and identity fields. A new request can advance a deferred decision. Completion depends on the generated handler and a real follow-up event. Service writes still need stable idempotency keys to cover crashes between a remote effect and a local save.

[Retry policy](src/retry.ts) uses growing delays with jitter and honors Retry-After. [World requests](src/world/client.ts) and [generated clients](src/pipeline/product-template.ts) limit calls by available time and stop using rejected credentials. On Relay startup the worker checks the latest tracked pre-deployment order and probes its factory token before resuming. It can reuse interviews, the issue and saved specification. Later stages may rerun. Deployment and active child processes are outside automatic recovery.
