# Verified Delivery Harness

The Friday worker receives Factory v1 orders through Relay, interviews the client, generates a versioned TypeScript product, runs independent checks and serves deliveries. [Design](DESIGN.md) explains how a change reaches traffic. [Claims and limitations](CLAIMS.md) distinguishes live evidence from rehearsals.

## Run the Friday worker

Use Node.js 24, npm and Git. From the harness root, install and check the code before entering secrets.

```bash
npm ci
npm run build
npm test
```

Register a Factory front door endpoint with Relay. Create a private, ignored `.env` with the following variable names. Replace placeholders locally. Use a dedicated bot with permission to create private repositories, push commits and tags, and manage issues. Keep the model and Relay keys separate.

```dotenv
SIMHOURS_RELAY_KEY=<relay-endpoint-key>
SIMHOURS_MODEL_OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
SIMHOURS_MODEL_API_KEY=<gemini-key>
FACTORY_BOT_LOGIN=<bot-login>
FACTORY_BOT_TOKEN=<bot-token>
```

Leave `SIMHOURS_GIT_REMOTE` unset for bot publishing. A configured remote overrides bot provisioning. Leave `SIMHOURS_WORKDIR` and `HARNESS_ARTIFACTS_DIR` unset to keep private state under `.workdir/` and submission records at the repository root. Existing shell variables can override the file.

```bash
npm run verify:bot
npm run friday:fast
```

The first command checks identity only. The second starts a single polling worker from `dist/`. Rebuild after source edits. Stop any other worker using the same key. Check endpoint health and run the Factory contract-check rehearsal through this endpoint before starting Larkspur Pantry. Keep the worker online through close and mark the chosen run in Sim Hours. The instructor removed the separate sandbox evaluation.

## Local Factory replay

Run `npm run replay:factory` with the Friday Gemini configuration. It uses model quota. Git pushes go to a temporary local repository and world calls go to a local MCP server. No Sim Hours attempt is created.

The fixture reuses the Factory order, stakeholder answer, tool schemas, ticket responses and delivery sequence. Balances, credentials and the schedule payload are synthetic. It checks the two releases, duplicates, one refund and reply per ticket, the v2 approval post and the scheduled response. The default run waits for each build before delivering.

For a local regression check using the December 19 product tags from the 73-point run, run the following from the original workspace with those tags in `.workdir/products`. This copies both releases into a temporary repository and replaces their runtime with the current template. It simulates the recorded change duration and concurrent delivery arrival times. The empty structured content envelope is a compatibility test since the debrief only records the service result.

```bash
REPLAY_PRODUCT=contract-check-shop-fe45bd17 REPLAY_ENVELOPE=empty REPLAY_TIMING=1 node --import tsx scripts/replay-factory.ts
```

## Registered routes

[Friday profile](scripts/friday-profile.mjs) sets the following Gemini models for the two coding harnesses registered in [config](src/config.ts).

| Stage | Harness | Model |
|---|---|---|
| Discovery and optional runtime language processing | ts-structured-synth | gemini-2.5-flash |
| Mold synthesis | ts-structured-synth | gemini-3.1-flash-lite |
| Implementation and repair | ts-agentic-loop | gemini-3.1-flash-lite |
| Independent examination | ts-structured-synth | gemini-3.5-flash-lite |

The profile uses one provider with separate model IDs. [Routing policy](src/llm/router.ts) can be overridden by `routing-policy.json`. Inspect the run's model-call log for actual selections. The plain `npm run relay` command uses environment settings and defaults instead of the Friday profile.

## Reproduce and submit evidence

- `npm run verify:friday` runs local integration tests. `npm run verify:halden` exercises the separate [Halden snapshots](verification/halden/README.md). The specialized interim worker starts with `npm run wednesday`.
- `npm run rehearse:fast` uses model quota with a local product remote. `npm run rehearse:github` and `npm run rehearse:freight` also create private GitHub repositories under the configured rehearsal identity. These scripts simulate Sim Hours locally.
- After the selected run closes, run `npm run evidence -- .` and `npm run audit:submission -- <run-id>` from this directory. The audit checks local evidence and copies versioned checks for review. See [results](RESULTS.md) and [releases](RELEASES.md).
- Review exported tests, logs and reports for secrets, personal information and grader access before staging. Keep raw tokens, databases, `.env`, and the full work directory private. Update [claims](CLAIMS.md) with the selected run, debrief misses and any additional limitations. Commit the reviewed records and use `git rev-parse HEAD` for the submission commit.
- Supply the harness and product repository links on the submission page, plus a checks repository link if checks are separate. Attach any supporting files outside the repositories directly and name them in CLAIMS.md. The missing Halden product history remains a submission gap.

## Authorship and dependencies

The project-specific work includes Factory dispatch, discovery, mold generation, build and examination loops, SQLite state, deployment, evidence scripts and the specialized Wednesday desk. Development included Codex assistance. Generated product code and tests are model outputs. The [dependency manifest](package.json) and [lockfile](package-lock.json) credit the Model Context Protocol SDK for transport, Zod and Ajv for validation, TypeScript and tsx for compilation and test execution. Node supplies SQLite, HTTP and the test runner. The instructor's contract defines the interface. The rehearsal clients and fixtures are local simulations.

## Clean checkout

Four Wednesday tests skip when local replay and trace files are absent. See [preflight output](verification/preflight/test-summary.txt). The [submission audit test](tests/submission.test.ts) clones the included Stagecraft bundle locally and checks that a mismatched release register fails.
