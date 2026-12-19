# Halden offline verification

Run `npm run verify:halden` from the repository root or the extracted bundle with Node 24. The standalone command is `node scripts/verify-halden.mjs`. No install, .env, external services, or model credentials are needed.

The runner starts a clean Node process for each version and trial, uses in-memory state, and supplies only mock World responses. The process environment excludes credentials. The offline guard fails the trial on attempted fetch or socket connections. Missing, skipped, cancelled, or failing tests make the command exit nonzero.

| Snapshot | Checks per trial | Trials |
| --- | ---: | ---: |
| v1 | 37 | 3 |
| v2 | 45 | 3 |

The app sources and policies come from fresh dry run WNxig1. v1 was released locally at 1e6d5e54. v2 is the unreleased candidate from that run. Verification checks these snapshots against their unit tests, current public regressions, and independent tests. It does not run discovery, generate code, mutate the apps, or deploy releases.

The v2 retry test formerly expected a refund with no order fixture. Both offline and newly generated Halden suites now use `scripts/halden-retry.mjs`. It checks two 503 responses followed by a successful ticket fetch. A $100 order on day 30 must produce exactly one $92 refund. A missing order must leave the ticket waiting for the customer without issuing a payment or label. The v1 single-retry test is retained too.

Keep the independent tests outside the product directories. When intentionally updating snapshots or adding tests, inspect any count change before updating the expected totals in the runner.
