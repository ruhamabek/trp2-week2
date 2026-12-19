# Release register

## Halden Trail

Run `01a28029-0f79-715a-9c8f-85d1fb6fc346` used the [Wednesday worker](src/wednesday/harness.ts). It announced a product and version without a commit. The times below are local trace times immediately after Sim Hours accepted each announcement. See the [selected trace fields](verification/halden/live/releases.jsonl), [export script](scripts/export-halden-releases.mjs) and [delivery log](deliveries/01a28029-0f79-715a-9c8f-85d1fb6fc346.jsonl).

| Product | Version | UTC | Order | Commit |
|---|---|---|---|---|
| halden-trail-b1320428 | 1.0.0 | 2026-12-16T18:43:41.338Z | halden-order-1 | Unavailable |
| halden-trail-b1320428 | 1.1.0 | 2026-12-16T18:48:00.424Z | halden-change-1 | Unavailable |

The [offline snapshots](verification/halden/README.md) have separate provenance. No historical Halden product repository or bot issue is established by this register.

## Friday worker

[HarnessStore.recordRelease](src/store/db.ts) appends a row after a successful announcement. Match each row against the release stage in `ledger/<run>.jsonl`, its issue and the product Git history. Use the run ID to distinguish practice from the selected assignment. Synthetic rehearsals have separate records under [verification](verification/).

| Product | Version | Commit | Time (UTC) | Sim Hours Run | Order | Notes |
|---|---|---|---|---|---|---|
