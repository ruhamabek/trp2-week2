# Recorded results

Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.

## run-e2e

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|polar-depot|v1|discover|gemini-2.5-flash|success|4832|0.0012765|
|polar-depot|v1|mold|gemini-3.1-flash-lite|success|3231|0.0049530|
|polar-depot|v1|implement|gemini-3.1-flash-lite|success|7601|0.0093340|
|polar-depot|v1|examiner|gemini-3.5-flash-lite|success|11051|0.0100620|
|polar-depot|v1|release|none|success|632|0.0000000|
|polar-depot|v2|discover|gemini-2.5-flash|success|6266|0.0013205|
|polar-depot|v2|mold|gemini-3.1-flash-lite|success|6892|0.0058610|
|polar-depot|v2|implement|gemini-3.1-flash-lite|success|7639|0.0111300|
|polar-depot|v2|examiner|gemini-3.5-flash-lite|success|24412|0.0095800|
|polar-depot|v2|release|none|success|650|0.0000000|

- polar-depot v1 (ord-v1) took 27347 recorded ms, estimated $0.0256255. Commit `297b55987ffde8b04ab0ec54be8797ff1221ed2c`.
- polar-depot v2 (ord-v2) took 45859 recorded ms, estimated $0.0278915. Commit `4d30ae1aa42acec256bc46ed697a5d257524b649`.

v1 / handled × 5 · v2 / handled × 28.

33 uncached deliveries, mean 289.8 ms. Allocated build cost $0.0016217 per delivery.

## Routing evidence

The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.

A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.

### Stage routing totals (`ledger/`)

|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|
|discover|gemini-2.5-flash|2|2|11098|0.0025970|
|mold|gemini-3.1-flash-lite|2|2|10123|0.0108140|
|implement|gemini-3.1-flash-lite|2|2|15240|0.0204640|
|examiner|gemini-3.5-flash-lite|2|2|35463|0.0196420|

### Observed provider calls (`model-calls/`)

|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|---:|
|gemini-2.5-flash|gemini-2.5-flash|4|6315|281|10573|0.0025970|
|gemini-3.1-flash-lite|gemini-3.1-flash-lite|4|11866|4853|19292|0.0312780|
|gemini-3.5-flash-lite|gemini-3.5-flash-lite|2|4886|3689|31444|0.0196420|
