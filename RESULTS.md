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

## 01a28e62-182c-77b7-a05f-44825a161523

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-d7c92e81|v1|discover|gemini-2.5-flash|success|15383|0.0051188|
|contract-check-shop-d7c92e81|v1|mold|gemini-3.1-flash-lite|success|6934|0.0098590|
|contract-check-shop-d7c92e81|v1|implement|gemini-3.1-flash-lite|success|43587|0.0268560|
|contract-check-shop-d7c92e81|v1|examiner|gemini-3.5-flash-lite|success|5715|0.0110510|
|contract-check-shop-d7c92e81|v1|practice|none|skipped|1|0.0000000|
|contract-check-shop-d7c92e81|v1|release|none|success|7152|0.0000000|
|contract-check-shop-d7c92e81|v2|pipeline|none|failed|0|0.0000000|

- contract-check-shop-d7c92e81 v1 (["Wednesday","01a28e62-182c-77b7-a05f-44825a161523","check-order-1"]) took 78772 recorded ms, estimated $0.0528848. Commit `72a79778ba5248ffcbc5f97d8b75b5d647a2ea3c`.

v1 / rejected × 3.

3 uncached deliveries, mean 22.3 ms. Allocated build cost $0.0176283 per delivery.

## 01a28e76-31ab-7113-b993-d80121de5cad

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-284a9689|v1|discover|gemini-2.5-flash|success|16494|0.0049032|
|contract-check-shop-284a9689|v1|mold|gemini-3.1-flash-lite|success|5589|0.0103860|
|contract-check-shop-284a9689|v1|implement|gemini-3.1-flash-lite|success|38371|0.0265040|
|contract-check-shop-284a9689|v1|examiner|gemini-3.5-flash-lite|success|6684|0.0121680|
|contract-check-shop-284a9689|v1|practice|none|skipped|0|0.0000000|
|contract-check-shop-284a9689|v1|release|none|success|6193|0.0000000|
|contract-check-shop-284a9689|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-284a9689|v2|mold|gemini-3.1-flash-lite|success|3525|0.0073320|
|contract-check-shop-284a9689|v2|implement|gemini-3.1-flash-lite|success|5378|0.0120880|
|contract-check-shop-284a9689|v2|examiner|gemini-3.5-flash-lite|failed|5199|0.0132600|
|contract-check-shop-284a9689|v2|repair|gemini-3.1-flash-lite|failed|132353|0.0421410|
|contract-check-shop-284a9689|v2|examiner|gemini-3.5-flash-lite|failed|370|0.0000000|
|contract-check-shop-284a9689|v2|repair|gemini-3.1-flash-lite|failed|124968|0.0421690|
|contract-check-shop-284a9689|v2|examiner|gemini-3.5-flash-lite|failed|349|0.0000000|
|contract-check-shop-284a9689|v2|pipeline|none|failed|0|0.0000000|

- contract-check-shop-284a9689 v1 (["Wednesday","01a28e76-31ab-7113-b993-d80121de5cad","check-order-1"]) took 73331 recorded ms, estimated $0.0539612. Commit `682ade2c7bb838fe0421b6906366b8ad0b7785d3`.

v1 / rejected × 2 · v1 / handled × 1.

3 uncached deliveries, mean 1634.3 ms. Allocated build cost $0.0569837 per delivery.

## 01a28ec7-c0f6-752f-b1e0-e1b85db5011a

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-d440b988|v1|discover|gemini-2.5-flash|success|25200|0.0049343|
|contract-check-shop-d440b988|v1|mold|gemini-3.1-flash-lite|success|7142|0.0103150|
|contract-check-shop-d440b988|v1|implement|gemini-3.1-flash-lite|success|36230|0.0391200|
|contract-check-shop-d440b988|v1|examiner|gemini-3.5-flash-lite|success|6278|0.0120390|
|contract-check-shop-d440b988|v1|practice|none|skipped|1|0.0000000|
|contract-check-shop-d440b988|v1|release|none|success|4373|0.0000000|

- contract-check-shop-d440b988 v1 (["Wednesday","01a28ec7-c0f6-752f-b1e0-e1b85db5011a","check-order-1"]) took 79224 recorded ms, estimated $0.0664083. Commit `41d5034c2ece834afa3b5b32125e22b472c9f4db`.

v1 / rejected × 2 · v1 / handled × 1.

3 uncached deliveries, mean 31670.3 ms. Allocated build cost $0.0221361 per delivery.

## 01a28ecb-a3aa-736d-9c65-c8b57760d306

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-8f39d32e|v1|discover|gemini-2.5-flash|success|12605|0.0037273|
|contract-check-shop-8f39d32e|v1|mold|gemini-3.1-flash-lite|success|6222|0.0107980|
|contract-check-shop-8f39d32e|v1|implement|gemini-3.1-flash-lite|failed|135367|0.0638570|
|contract-check-shop-8f39d32e|v1|pipeline|none|failed|0|0.0000000|


## 01a28f50-04da-7765-9d33-7a9c9f1dea8f

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-8b4b08fb|v1|pipeline|none|failed|0|0.0000000|


## 01a28f8d-713a-709e-b887-4fffa08289e1

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-fe45bd17|v1|discover|gemini-2.5-flash|success|62663|0.0037106|
|contract-check-shop-fe45bd17|v1|mold|gemini-3.1-flash-lite|success|6492|0.0098550|
|contract-check-shop-fe45bd17|v1|implement|gemini-3.1-flash-lite|success|48191|0.0219900|
|contract-check-shop-fe45bd17|v1|examiner|gemini-3.5-flash-lite|success|5369|0.0107460|
|contract-check-shop-fe45bd17|v1|practice|none|skipped|0|0.0000000|
|contract-check-shop-fe45bd17|v1|release|none|success|7246|0.0000000|
|contract-check-shop-fe45bd17|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-fe45bd17|v2|mold|gemini-3.1-flash-lite|success|3244|0.0049290|
|contract-check-shop-fe45bd17|v2|implement|gemini-3.1-flash-lite|success|10684|0.0164340|
|contract-check-shop-fe45bd17|v2|examiner|gemini-3.5-flash-lite|success|7173|0.0143560|
|contract-check-shop-fe45bd17|v2|practice|none|skipped|0|0.0000000|
|contract-check-shop-fe45bd17|v2|release|none|success|19145|0.0000000|

- contract-check-shop-fe45bd17 v1 (["Wednesday","01a28f8d-713a-709e-b887-4fffa08289e1","check-order-1"]) took 129961 recorded ms, estimated $0.0463016. Commit `95d789577572ef907aae6a27a12038e1505b2152`.
- contract-check-shop-fe45bd17 v2 (["Wednesday","01a28f8d-713a-709e-b887-4fffa08289e1","check-change-1"]) took 40250 recorded ms, estimated $0.0357190. Commit `5e2b78b8ac1143eb93f0d3c0add04c9a65802dda`.

v1 / rejected × 3 · v1 / handled × 1.

4 uncached deliveries, mean 15619.5 ms. Allocated build cost $0.0205051 per delivery.

## 01a28fab-61aa-73cc-99e7-1529b92e86d3

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-9d13fa93|v1|discover|gemini-2.5-flash|success|20983|0.0037147|
|contract-check-shop-9d13fa93|v1|mold|gemini-3.1-flash-lite|success|5642|0.0102190|
|contract-check-shop-9d13fa93|v1|implement|gemini-3.1-flash-lite|success|41284|0.0204340|
|contract-check-shop-9d13fa93|v1|examiner|gemini-3.5-flash-lite|success|5975|0.0106060|
|contract-check-shop-9d13fa93|v1|practice|none|skipped|1|0.0000000|
|contract-check-shop-9d13fa93|v1|release|none|success|7894|0.0000000|
|contract-check-shop-9d13fa93|v2|discover|gemini-2.5-flash|success|5|0.0000000|
|contract-check-shop-9d13fa93|v2|mold|gemini-3.1-flash-lite|success|3365|0.0054530|
|contract-check-shop-9d13fa93|v2|implement|gemini-3.1-flash-lite|success|10378|0.0148310|
|contract-check-shop-9d13fa93|v2|examiner|gemini-3.5-flash-lite|success|6545|0.0129650|
|contract-check-shop-9d13fa93|v2|practice|none|skipped|0|0.0000000|
|contract-check-shop-9d13fa93|v2|release|none|success|9754|0.0000000|

- contract-check-shop-9d13fa93 v1 (["Wednesday","01a28fab-61aa-73cc-99e7-1529b92e86d3","check-order-1"]) took 81779 recorded ms, estimated $0.0449737. Commit `61cea133df265bd9409fe68b41c04861669774af`.
- contract-check-shop-9d13fa93 v2 (["Wednesday","01a28fab-61aa-73cc-99e7-1529b92e86d3","check-change-1"]) took 30047 recorded ms, estimated $0.0332490. Commit `13cfb10ae4cb1afbefbee112d373653317149b25`.

v1 / rejected × 2 · v2 / handled × 1 · v2 / rejected × 1.

4 uncached deliveries, mean 8818.5 ms. Allocated build cost $0.0195557 per delivery.

## 01a28fe3-cc4d-7183-9130-da13aedaad4f

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-73411d8b|v1|discover|gemini-2.5-flash|success|16337|0.0048972|
|contract-check-shop-73411d8b|v1|mold|gemini-3.1-flash-lite|success|5422|0.0100780|
|contract-check-shop-73411d8b|v1|implement|gemini-3.1-flash-lite|success|8210|0.0122910|
|contract-check-shop-73411d8b|v1|examiner|gemini-3.5-flash-lite|success|5896|0.0114890|
|contract-check-shop-73411d8b|v1|practice|none|skipped|0|0.0000000|
|contract-check-shop-73411d8b|v1|release|none|success|5146|0.0000000|
|contract-check-shop-73411d8b|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-73411d8b|v2|mold|gemini-3.1-flash-lite|success|3937|0.0052770|
|contract-check-shop-73411d8b|v2|implement|gemini-3.1-flash-lite|success|13854|0.0146930|
|contract-check-shop-73411d8b|v2|examiner|gemini-3.5-flash-lite|success|6914|0.0132230|
|contract-check-shop-73411d8b|v2|practice|none|skipped|0|0.0000000|
|contract-check-shop-73411d8b|v2|release|none|success|7017|0.0000000|

- contract-check-shop-73411d8b v1 (["Wednesday","01a28fe3-cc4d-7183-9130-da13aedaad4f","check-order-1"]) took 41011 recorded ms, estimated $0.0387552. Commit `5619647346600e4874366a03232afa0783bb1d6a`.
- contract-check-shop-73411d8b v2 (["Wednesday","01a28fe3-cc4d-7183-9130-da13aedaad4f","check-change-1"]) took 31726 recorded ms, estimated $0.0331930. Commit `93ceeee406638ead9e40bc6d51eb6ae62f2ca6f8`.

v1 / handled × 1 · v2 / handled × 1 · v2 / rejected × 1.

3 uncached deliveries, mean 19372.3 ms. Allocated build cost $0.0239827 per delivery.

## 01a28ff7-51e2-76a8-abf1-6af0e6fdb71f

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-e7c83e0f|v1|discover|gemini-2.5-flash|success|16455|0.0049403|
|contract-check-shop-e7c83e0f|v1|mold|gemini-3.1-flash-lite|success|6996|0.0102860|
|contract-check-shop-e7c83e0f|v1|implement|gemini-3.1-flash-lite|failed|145570|0.0533490|
|contract-check-shop-e7c83e0f|v1|pipeline|none|failed|0|0.0000000|


## 01a29036-dd89-748a-8333-d513cdfcb2d8

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-7d124bc4|v1|discover|gemini-2.5-flash|success|17975|0.0035842|
|contract-check-shop-7d124bc4|v1|mold|gemini-3.1-flash-lite|success|7929|0.0094900|
|contract-check-shop-7d124bc4|v1|implement|gemini-3.1-flash-lite|success|13373|0.0125820|
|contract-check-shop-7d124bc4|v1|examiner|gemini-3.5-flash-lite|failed|3678|0.0109560|
|contract-check-shop-7d124bc4|v1|repair|gemini-3.1-flash-lite|success|7571|0.0082570|
|contract-check-shop-7d124bc4|v1|examiner|gemini-3.5-flash-lite|success|2549|0.0000000|
|contract-check-shop-7d124bc4|v1|practice|none|skipped|0|0.0000000|
|contract-check-shop-7d124bc4|v1|release|none|success|4945|0.0000000|
|contract-check-shop-7d124bc4|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-7d124bc4|v2|mold|gemini-3.1-flash-lite|success|2951|0.0047260|
|contract-check-shop-7d124bc4|v2|implement|gemini-3.1-flash-lite|success|11394|0.0162490|
|contract-check-shop-7d124bc4|v2|examiner|gemini-3.5-flash-lite|success|5206|0.0103010|
|contract-check-shop-7d124bc4|v2|practice|none|skipped|0|0.0000000|
|contract-check-shop-7d124bc4|v2|release|none|success|4819|0.0000000|

- contract-check-shop-7d124bc4 v1 (["Wednesday","01a29036-dd89-748a-8333-d513cdfcb2d8","check-order-1"]) took 58020 recorded ms, estimated $0.0448692. Commit `907fac410a9e6dccd65ce09526bb3264d2d25adb`.
- contract-check-shop-7d124bc4 v2 (["Wednesday","01a29036-dd89-748a-8333-d513cdfcb2d8","check-change-1"]) took 24374 recorded ms, estimated $0.0312760. Commit `22e970aac0243850978cc48afc841fe740504cbb`.

v1 / handled × 1 · v2 / handled × 2.

3 uncached deliveries, mean 15024.3 ms. Allocated build cost $0.0253817 per delivery.

## 01a2903f-9674-7675-9013-0a9689337e09

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-962ff2d7|v1|discover|gemini-2.5-flash|success|22220|0.0048470|
|contract-check-shop-962ff2d7|v1|mold|gemini-3.1-flash-lite|success|6336|0.0107090|
|contract-check-shop-962ff2d7|v1|implement|gemini-3.1-flash-lite|success|13147|0.0157920|
|contract-check-shop-962ff2d7|v1|examiner|gemini-3.5-flash-lite|failed|3793|0.0115240|
|contract-check-shop-962ff2d7|v1|repair|gemini-3.1-flash-lite|failed|114752|0.0330260|
|contract-check-shop-962ff2d7|v1|examiner|gemini-3.5-flash-lite|failed|308|0.0000000|
|contract-check-shop-962ff2d7|v1|repair|gemini-3.1-flash-lite|failed|111344|0.0330300|
|contract-check-shop-962ff2d7|v1|examiner|gemini-3.5-flash-lite|failed|304|0.0000000|
|contract-check-shop-962ff2d7|v1|pipeline|none|failed|0|0.0000000|


## 01a290f3-1496-759e-8125-346373abd34d

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-5c777938|v1|discover|gemini-2.5-flash|success|12804|0.0049625|
|contract-check-shop-5c777938|v1|mold|gemini-3.1-flash-lite|success|6261|0.0106660|
|contract-check-shop-5c777938|v1|implement|gemini-3.1-flash-lite|success|11395|0.0130340|
|contract-check-shop-5c777938|v1|examiner|gemini-3.5-flash-lite|failed|4859|0.0135810|
|contract-check-shop-5c777938|v1|repair|gemini-3.1-flash-lite|failed|48701|0.0417820|
|contract-check-shop-5c777938|v1|examiner|gemini-3.5-flash-lite|failed|325|0.0000000|
|contract-check-shop-5c777938|v1|repair|gemini-3.1-flash-lite|success|20854|0.0118980|
|contract-check-shop-5c777938|v1|examiner|gemini-3.5-flash-lite|success|2227|0.0000000|
|contract-check-shop-5c777938|v1|practice|none|skipped|1|0.0000000|
|contract-check-shop-5c777938|v1|release|none|success|3948|0.0000000|
|contract-check-shop-5c777938|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-5c777938|v2|mold|gemini-3.1-flash-lite|success|3165|0.0059210|
|contract-check-shop-5c777938|v2|implement|gemini-3.1-flash-lite|failed|198027|0.0560310|
|contract-check-shop-5c777938|v2|pipeline|none|failed|0|0.0000000|

- contract-check-shop-5c777938 v1 (["Wednesday","01a290f3-1496-759e-8125-346373abd34d","check-order-1"]) took 111375 recorded ms, estimated $0.0959235. Commit `ea2f1649a4545382466112fede6b2cb77cd60319`.

v1 / handled × 1.

1 uncached deliveries, mean 2675.0 ms. Allocated build cost $0.1578755 per delivery.

## 01a290f6-800f-7508-bb43-13b7aac1b7c7

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|contract-check-shop-61bdb143|v1|discover|gemini-2.5-flash|success|23051|0.0050416|
|contract-check-shop-61bdb143|v1|mold|gemini-3.1-flash-lite|success|7164|0.0103120|
|contract-check-shop-61bdb143|v1|implement|gemini-3.1-flash-lite|success|14076|0.0130150|
|contract-check-shop-61bdb143|v1|examiner|gemini-3.5-flash-lite|failed|4193|0.0105580|
|contract-check-shop-61bdb143|v1|repair|gemini-3.1-flash-lite|success|33329|0.0082190|
|contract-check-shop-61bdb143|v1|examiner|gemini-3.5-flash-lite|success|1844|0.0000000|
|contract-check-shop-61bdb143|v1|practice|none|skipped|0|0.0000000|
|contract-check-shop-61bdb143|v1|release|none|success|4327|0.0000000|
|contract-check-shop-61bdb143|v2|discover|gemini-2.5-flash|success|4|0.0000000|
|contract-check-shop-61bdb143|v2|mold|gemini-3.1-flash-lite|success|3269|0.0053850|
|contract-check-shop-61bdb143|v2|implement|gemini-3.1-flash-lite|success|11361|0.0168040|
|contract-check-shop-61bdb143|v2|examiner|gemini-3.5-flash-lite|success|6427|0.0129570|
|contract-check-shop-61bdb143|v2|practice|none|skipped|0|0.0000000|
|contract-check-shop-61bdb143|v2|release|none|success|4333|0.0000000|

- contract-check-shop-61bdb143 v1 (["Wednesday","01a290f6-800f-7508-bb43-13b7aac1b7c7","check-order-1"]) took 87984 recorded ms, estimated $0.0471456. Commit `b6839c94a433bae7ce52e42742926e6a199fc2a8`.
- contract-check-shop-61bdb143 v2 (["Wednesday","01a290f6-800f-7508-bb43-13b7aac1b7c7","check-change-1"]) took 25394 recorded ms, estimated $0.0351460. Commit `ee0cde3c1e938afcc398ce22fb74267b62971ec4`.

v1 / handled × 1 · v2 / handled × 2.

3 uncached deliveries, mean 15476.3 ms. Allocated build cost $0.0274305 per delivery.

## 01a290fa-c49a-7364-af37-c58167f3c05e

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|larkspur-pantry-3c8c05bd|v1|pipeline|none|failed|0|0.0000000|
|larkspur-pantry-3c8c05bd|v1|discover|gemini-2.5-flash|success|32001|0.0070346|
|larkspur-pantry-3c8c05bd|v1|mold|gemini-3.1-flash-lite|success|3446|0.0125330|
|larkspur-pantry-3c8c05bd|v1|implement|gemini-3.1-flash-lite|success|16991|0.0176140|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|failed|4600|0.0158220|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|failed|4055|0.0149740|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|failed|4649|0.0163740|
|larkspur-pantry-3c8c05bd|v1|pipeline|none|failed|0|0.0000000|
|larkspur-pantry-3c8c05bd|v1|implement|gemini-3.1-flash-lite|success|144007|0.0575170|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|failed|5330|0.0175730|
|larkspur-pantry-3c8c05bd|v1|repair|gemini-3.1-flash-lite|success|36760|0.0095850|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|failed|2341|0.0000000|
|larkspur-pantry-3c8c05bd|v1|examiner|gemini-3.5-flash-lite|success|8287|0.0174090|
|larkspur-pantry-3c8c05bd|v1|practice|none|skipped|1|0.0000000|
|larkspur-pantry-3c8c05bd|v1|release|none|success|5858|0.0000000|
|larkspur-pantry-3c8c05bd|v2|discover|gemini-2.5-flash|success|8|0.0000000|
|larkspur-pantry-3c8c05bd|v2|mold|gemini-3.1-flash-lite|success|6335|0.0069380|
|larkspur-pantry-3c8c05bd|v2|implement|gemini-3.1-flash-lite|failed|186872|0.0707810|
|larkspur-pantry-3c8c05bd|v2|pipeline|none|failed|0|0.0000000|

- larkspur-pantry-3c8c05bd v1 (larkspur-order-1) took 268326 recorded ms, estimated $0.1864356. Commit `b4010ae6db45707482f1529f50e96124ec63b128`.

v1 / handled × 140 · v1 / deferred × 1.

141 uncached deliveries, mean 1509.9 ms. Allocated build cost $0.0018734 per delivery.

## 01a29150-2ae3-71d3-8676-ada860d21c0d

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|larkspur-pantry-3ae5440f|v1|discover|gemini-2.5-flash|success|53246|0.0094575|
|larkspur-pantry-3ae5440f|v1|mold|gemini-3.1-flash-lite|success|4499|0.0149210|
|larkspur-pantry-3ae5440f|v1|implement|none|success|3791|0.0000000|
|larkspur-pantry-3ae5440f|v1|examiner|gemini-3.5-flash-lite|failed|10933|0.0229350|
|larkspur-pantry-3ae5440f|v1|examiner|gemini-3.5-flash-lite|failed|6556|0.0226130|
|larkspur-pantry-3ae5440f|v1|examiner|gemini-3.5-flash-lite|success|9400|0.0232330|
|larkspur-pantry-3ae5440f|v1|practice|none|skipped|1|0.0000000|
|larkspur-pantry-3ae5440f|v1|release|none|success|6200|0.0000000|
|larkspur-pantry-3ae5440f|v2|discover|gemini-2.5-flash|success|11|0.0000000|
|larkspur-pantry-3ae5440f|v2|mold|gemini-3.1-flash-lite|success|8377|0.0103550|
|larkspur-pantry-3ae5440f|v2|implement|none|success|3914|0.0000000|
|larkspur-pantry-3ae5440f|v2|examiner|gemini-3.5-flash-lite|failed|7066|0.0213460|
|larkspur-pantry-3ae5440f|v2|repair|gemini-3.1-flash-lite|failed|90660|0.0545440|
|larkspur-pantry-3ae5440f|v2|examiner|gemini-3.5-flash-lite|failed|507|0.0000000|
|larkspur-pantry-3ae5440f|v2|repair|gemini-3.1-flash-lite|failed|119330|0.0443920|
|larkspur-pantry-3ae5440f|v2|examiner|gemini-3.5-flash-lite|failed|472|0.0000000|
|larkspur-pantry-3ae5440f|v2|pipeline|none|failed|0|0.0000000|

- larkspur-pantry-3ae5440f v1 (["Wednesday","01a29150-2ae3-71d3-8676-ada860d21c0d","larkspur-order-1"]) took 94626 recorded ms, estimated $0.0931595. Commit `0ed2c681727f83dec332f42ed1116a378675231d`.

v1 / handled × 141 · v1 / deferred × 170.

311 uncached deliveries, mean 937.8 ms. Allocated build cost $0.0007196 per delivery.

## 01a29183-05d6-727b-88d1-b5762accbbc7

|Product|Version|Stage|Configured model|Outcome|ms|Estimated USD|
|---|---|---|---|---|---:|---:|
|larkspur-pantry-0222c179|v1|discover|gemini-2.5-flash|success|55250|0.0080641|
|larkspur-pantry-0222c179|v1|mold|gemini-3.1-flash-lite|success|4416|0.0147770|
|larkspur-pantry-0222c179|v1|implement|none|success|4671|0.0000000|
|larkspur-pantry-0222c179|v1|examiner|gemini-3.5-flash-lite|success|2650|0.0000000|
|larkspur-pantry-0222c179|v1|practice|none|skipped|0|0.0000000|
|larkspur-pantry-0222c179|v1|release|none|success|6144|0.0000000|
|larkspur-pantry-0222c179|v2|discover|gemini-2.5-flash|success|8|0.0000000|
|larkspur-pantry-0222c179|v2|mold|gemini-3.1-flash-lite|success|7125|0.0104940|
|larkspur-pantry-0222c179|v2|implement|none|success|5598|0.0000000|
|larkspur-pantry-0222c179|v2|examiner|gemini-3.5-flash-lite|success|2841|0.0000000|
|larkspur-pantry-0222c179|v2|practice|none|skipped|0|0.0000000|
|larkspur-pantry-0222c179|v2|release|none|success|4538|0.0000000|

- larkspur-pantry-0222c179 v1 (["Wednesday","01a29183-05d6-727b-88d1-b5762accbbc7","larkspur-order-1"]) took 73131 recorded ms, estimated $0.0228411. Commit `4aa217fba276e2958dd6d027632990e3d4e31194`.
- larkspur-pantry-0222c179 v2 (["Wednesday","01a29183-05d6-727b-88d1-b5762accbbc7","larkspur-change-1"]) took 20110 recorded ms, estimated $0.0104940. Commit `6a9629da6974bb08295e79a652f3face6018d20f`.

v1 / handled × 150 · v1 / deferred × 1 · v2 / handled × 159.

310 uncached deliveries, mean 2217.5 ms. Allocated build cost $0.0001075 per delivery.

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

### Stage routing totals (`ledger/`)

|Stage|Configured model|Runs|Succeeded|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|
|discover|gemini-2.5-flash|25|25|402723|0.0789379|
|mold|gemini-3.1-flash-lite|25|25|135783|0.2320140|
|implement|gemini-3.1-flash-lite|22|18|1157747|0.6118660|
|examiner|gemini-3.5-flash-lite|38|18|167867|0.3640590|
|repair|gemini-3.1-flash-lite|11|4|840622|0.3290430|

### Observed provider calls (`model-calls/`)

|Requested model|Actual model|Calls|Tokens in|Tokens out|Total ms|Estimated USD|
|---|---|---:|---:|---:|---:|---:|
|gemini-2.5-flash|gemini-2.5-flash|58|223353|5264|100925|0.0801659|
|gemini-3.1-flash-lite|gemini-3.1-flash-lite|97|687207|121429|2025107|1.1729230|
|gemini-3.5-flash-lite|gemini-3.5-flash-lite|25|133679|57595|121177|0.3640590|
