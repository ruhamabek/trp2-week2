# Recorded results

Generated from ledger/ and deliveries/ by scripts/evidence.mjs. USD figures are estimates at the rates in src/llm/client.ts. These are model estimates only. Flash Lite IDs use the fallback USD 1 input and USD 4 output per million tokens in estimateCostUsd. Runtime usage is unmeasured. Stage duration excludes gaps between stages. The per-delivery cost allocates recorded build cost across uncached requests and excludes runtime inference.

## Reading the records

The Halden reference run is `01a28029-0f79-715a-9c8f-85d1fb6fc346`. Root entries also include other attempts and diagnostic traffic. A recorded result does not establish grading selection or a correct business outcome. See [limitations](CLAIMS.md). Times below are local durations. Raw [delivery files](deliveries/) retain individual request IDs and timings.

## Synthetic rehearsals

Each directory has its own run-e2e ledger. Changes are v2 release orders. Totals include failed stages and repairs recorded in each ledger. The allocation divides the combined stage estimate by uncached deliveries.

| Evidence | v1 ms | v1 USD | Change ms | Change USD | Total USD | Deliveries | USD per delivery |
|---|---:|---:|---:|---:|---:|---:|---:|
|[polar](verification/polar/RESULTS.md)|27347|0.0256255|45859|0.0278915|0.0535170|33|0.0016217|
|[polar-final](verification/polar-final/RESULTS.md)|55976|0.0329687|37533|0.0307303|0.0636990|33|0.0019303|
|[stagecraft](verification/stagecraft/RESULTS.md)|106033|0.0330735|74051|0.0282657|0.0613392|33|0.0018588|
|[ridgefreight-6f1ace29](verification/ridgefreight-6f1ace29/RESULTS.md)|34631|0.0269928|42866|0.0298077|0.0568005|33|0.0017212|

## Root run records

## 01a27e3f-f381-72df-bad4-323e0d1371d9

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 1 · 1.1.0 / handled × 2.

3 uncached deliveries, mean 1609.0 ms.

## 01a27f38-62c7-73eb-8e44-28d37ecf0aa3

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 47.

47 uncached deliveries, mean 9606.0 ms.

## 01a27f6d-55cc-747c-8528-3bf651d3e567

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 2 · 1.1.0 / handled × 2.

4 uncached deliveries, mean 5737.5 ms.

## 01a27f71-a426-7682-ad3e-35f65d46d283

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 22 · 1.0.0 / deferred × 1 · 1.1.0 / deferred × 6 · 1.1.0 / handled × 15.

44 uncached deliveries, mean 49311.3 ms.

## 01a27fbb-4d61-70a9-9798-70c85aaa21c2

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 2 · 1.1.0 / handled × 2.

4 uncached deliveries, mean 2055.0 ms.

## 01a27fc0-0854-73ea-9ab3-a1049799e6bb

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 33 · 1.0.0 / deferred × 4.

37 uncached deliveries, mean 22074.2 ms.

## 01a27ff7-c8c0-7175-9067-36bab2dfdf94

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 1.

1 uncached deliveries, mean 12441.0 ms.

## 01a27fff-cad2-7523-919f-e778fb22d19d

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 2 · 1.1.0 / handled × 2.

4 uncached deliveries, mean 1535.0 ms.

## 01a28000-ff36-704a-9303-c6bc92cf8898

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 18 · 1.0.0 / deferred × 1 · 1.1.0 / handled × 14 · 1.1.0 / deferred × 6.

39 uncached deliveries, mean 15576.3 ms.

## 01a28027-389c-730d-82fb-699ce8ffa36e

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 2 · 1.1.0 / handled × 2.

4 uncached deliveries, mean 6578.0 ms.

## 01a28029-0f79-715a-9c8f-85d1fb6fc346

Stage ledger unavailable. No build cost inferred.

1.0.0 / handled × 22 · 1.0.0 / deferred × 1 · 1.1.0 / deferred × 6 · 1.1.0 / handled × 15.

44 uncached deliveries, mean 9846.2 ms.

## check-run_id

Stage ledger unavailable. No build cost inferred.

none / rejected × 1.

1 uncached deliveries, mean 2.0 ms.

## unknown-run

Stage ledger unavailable. No build cost inferred.

none / rejected × 1.

1 uncached deliveries, mean 1.0 ms.

## Routing evidence

The Friday profile in `scripts/friday-profile.mjs` assigns discovery to Gemini 2.5 Flash for short interview turns, implementation and repair to Gemini 3.1 Flash Lite for iterative generation, and examination to Gemini 3.5 Flash Lite for independent checks. Mold synthesis also uses the builder model. These are intended roles. Stage records identify configured routes and model-call files identify actual calls.

A model switch requires comparable before and after evidence to attribute a speed or cost improvement. The archived rehearsals use the same configured split. They establish observed costs and timings only.

The root stage ledger contains no recorded builds. There is no measured live build or change cost.
