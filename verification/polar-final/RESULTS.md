# Recorded results

Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.

## run-e2e

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|polar-depot|v1|discover|gemini-2.5-flash|success|6440|0.0013257|
|polar-depot|v1|mold|gemini-3.1-flash-lite|success|2864|0.0051350|
|polar-depot|v1|implement|gemini-3.1-flash-lite|success|35386|0.0166660|
|polar-depot|v1|examiner|gemini-3.5-flash-lite|success|10159|0.0098420|
|polar-depot|v1|practice|none|success|349|0.0000000|
|polar-depot|v1|release|none|success|778|0.0000000|
|polar-depot|v2|discover|gemini-2.5-flash|success|18781|0.0013893|
|polar-depot|v2|mold|gemini-3.1-flash-lite|success|3773|0.0057200|
|polar-depot|v2|implement|gemini-3.1-flash-lite|success|8169|0.0139800|
|polar-depot|v2|examiner|gemini-3.5-flash-lite|success|6149|0.0096410|
|polar-depot|v2|practice|none|skipped|0|0.0000000|
|polar-depot|v2|release|none|success|661|0.0000000|

- polar-depot v1 (ord-v1) took 55976 recorded ms, estimated $0.0329687. Commit `2a8fdecb0420406690da623a7312e0176b079573`.
- polar-depot v2 (ord-v2) took 37533 recorded ms, estimated $0.0307303. Commit `0cdcd918fc25f36fb172ae260bd65b17c839d9fb`.

v1 / handled × 5 · v2 / handled × 28.

33 uncached deliveries, mean 223.9 ms. Allocated build cost $0.0019303 per delivery.

## Routing evidence

The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.

A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.

### Stage routing totals (`ledger/`)

|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|
|discover|gemini-2.5-flash|2|2|25221|0.0027150|
|mold|gemini-3.1-flash-lite|2|2|6637|0.0108550|
|implement|gemini-3.1-flash-lite|2|2|43555|0.0306460|
|examiner|gemini-3.5-flash-lite|2|2|16308|0.0194830|

### Observed provider calls (`model-calls/`)

|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|---:|
|gemini-2.5-flash|gemini-2.5-flash|4|6800|270|24378|0.0027150|
|gemini-3.1-flash-lite|gemini-3.1-flash-lite|5|15997|6376|43678|0.0415010|
|gemini-3.5-flash-lite|gemini-3.5-flash-lite|2|4959|3631|11036|0.0194830|
