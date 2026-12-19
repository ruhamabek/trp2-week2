# Recorded results

Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.

## run-e2e

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|ridgefreight-6f1ace29|v1|discover|gemini-2.5-flash|success|5582|0.0014698|
|ridgefreight-6f1ace29|v1|mold|gemini-3.1-flash-lite|success|3445|0.0050680|
|ridgefreight-6f1ace29|v1|implement|gemini-3.1-flash-lite|success|9693|0.0103210|
|ridgefreight-6f1ace29|v1|examiner|gemini-3.5-flash-lite|success|7326|0.0101340|
|ridgefreight-6f1ace29|v1|practice|none|success|447|0.0000000|
|ridgefreight-6f1ace29|v1|release|none|success|8138|0.0000000|
|ridgefreight-6f1ace29|v2|discover|gemini-2.5-flash|success|3107|0.0014257|
|ridgefreight-6f1ace29|v2|mold|gemini-3.1-flash-lite|success|4120|0.0056260|
|ridgefreight-6f1ace29|v2|implement|gemini-3.1-flash-lite|success|13003|0.0125700|
|ridgefreight-6f1ace29|v2|examiner|gemini-3.5-flash-lite|success|10552|0.0101860|
|ridgefreight-6f1ace29|v2|practice|none|skipped|0|0.0000000|
|ridgefreight-6f1ace29|v2|release|none|success|12084|0.0000000|

- ridgefreight-6f1ace29 v1 (ord-v1) took 34631 recorded ms, estimated $0.0269928. Commit `179bb4448a06900ad9bb87d4054cb31ce92533dd`.
- ridgefreight-6f1ace29 v2 (ord-v2) took 42866 recorded ms, estimated $0.0298077. Commit `5dbc523a887a9b5d6e9e0d08d6a0a49205db6ba8`.

v1 / handled × 5 · v2 / handled × 28.

33 uncached deliveries, mean 319.9 ms. Allocated build cost $0.0017212 per delivery.

## Routing evidence

The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.

A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.

### Stage routing totals (`ledger/`)

|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|
|discover|gemini-2.5-flash|2|2|8689|0.0028955|
|mold|gemini-3.1-flash-lite|2|2|7565|0.0106940|
|implement|gemini-3.1-flash-lite|2|2|22696|0.0228910|
|examiner|gemini-3.5-flash-lite|2|2|17878|0.0203200|

### Observed provider calls (`model-calls/`)

|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|---:|
|gemini-2.5-flash|gemini-2.5-flash|4|6910|329|7720|0.0028955|
|gemini-3.1-flash-lite|gemini-3.1-flash-lite|4|13781|4951|21553|0.0335850|
|gemini-3.5-flash-lite|gemini-3.5-flash-lite|2|5420|3725|9459|0.0203200|
