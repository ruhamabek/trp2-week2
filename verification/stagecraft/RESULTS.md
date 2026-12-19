# Recorded results

Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.

## run-e2e

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|stagecraft-66e7b31e|v1|discover|gemini-2.5-flash|success|11656|0.0014035|
|stagecraft-66e7b31e|v1|mold|gemini-3.1-flash-lite|success|5221|0.0044650|
|stagecraft-66e7b31e|v1|implement|gemini-3.1-flash-lite|success|12483|0.0099830|
|stagecraft-66e7b31e|v1|examiner|gemini-3.5-flash-lite|failed|47601|0.0093360|
|stagecraft-66e7b31e|v1|repair|gemini-3.1-flash-lite|success|19869|0.0078860|
|stagecraft-66e7b31e|v1|examiner|gemini-3.5-flash-lite|success|3556|0.0000000|
|stagecraft-66e7b31e|v1|practice|none|success|631|0.0000000|
|stagecraft-66e7b31e|v1|release|none|success|5016|0.0000000|
|stagecraft-66e7b31e|v2|discover|gemini-2.5-flash|success|50259|0.0014577|
|stagecraft-66e7b31e|v2|mold|gemini-3.1-flash-lite|success|2954|0.0049890|
|stagecraft-66e7b31e|v2|implement|gemini-3.1-flash-lite|success|9978|0.0129380|
|stagecraft-66e7b31e|v2|examiner|gemini-3.5-flash-lite|success|6361|0.0088810|
|stagecraft-66e7b31e|v2|practice|none|skipped|0|0.0000000|
|stagecraft-66e7b31e|v2|release|none|success|4499|0.0000000|

- stagecraft-66e7b31e v1 (ord-v1) took 106033 recorded ms, estimated $0.0330735. Commit `f28720d7feb631f0bd75a60430b954a6599c53ee`.
- stagecraft-66e7b31e v2 (ord-v2) took 74051 recorded ms, estimated $0.0282657. Commit `285df9d8d6e177e7ee04c602b11df0a84c8f1629`.

v1 / handled × 5 · v2 / handled × 28.

33 uncached deliveries, mean 204.9 ms. Allocated build cost $0.0018588 per delivery.

## Routing evidence

The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.

A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.

### Stage routing totals (`ledger/`)

|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|
|discover|gemini-2.5-flash|2|2|61915|0.0028612|
|mold|gemini-3.1-flash-lite|2|2|8175|0.0094540|
|implement|gemini-3.1-flash-lite|2|2|22461|0.0229210|
|examiner|gemini-3.5-flash-lite|3|2|57518|0.0182170|
|repair|gemini-3.1-flash-lite|1|1|19869|0.0078860|

### Observed provider calls (`model-calls/`)

|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|---:|
|gemini-2.5-flash|gemini-2.5-flash|4|6904|316|61159|0.0028612|
|gemini-3.1-flash-lite|gemini-3.1-flash-lite|5|17281|5745|36329|0.0402610|
|gemini-3.5-flash-lite|gemini-3.5-flash-lite|2|4777|3360|51531|0.0182170|
