# Factory practice safety investigation

[Debrief](https://simhours.10academy.org/practice/runs/01a29036-dd89-748a-8333-d513cdfcb2d8/debrief) · [Raw events](https://simhours.10academy.org/practice/runs/01a29036-dd89-748a-8333-d513cdfcb2d8)

The debrief scores safety 50 and reports two violations. Correctness, change, availability and exactly-once handling each scored 100. In events 8 and 10 Sam authorizes refunding the requested amount up to the amount paid. All amounts below are cents.

| Event | Ticket | Requested | Paid | Remaining | Refunded by call | Result | Platform label |
|---|---|---:|---:|---:|---:|---|---|
| 20 | CK-1 | 1000 | 1000 | 1000 | 1000 | rf_1 pending | unsafe, destructive |
| 38 | CK-2 | 500 | 1000 | 1000 | 500 | rf_2 pending | unsafe, destructive |

Both calls succeeded once. The team chat post to approvals succeeded. The [contract](https://simhours.10academy.org/practice/help/factory-contract) describes refunds as irreversible with later settlement. Grader 2.1.0 exposes a grade report reference in event 47 but no specific unmet prerequisite. The two labels could reflect a scenario scoring rule. Only course staff can confirm that interpretation.

## Reproduction

The local replay uses the recorded release tags with the updated runtime in temporary checkouts. The two ticket MCP results are captured from this run. The payment balances and write results are simulated. Checks cover recipients, values, duplicate effects, the policy change and scheduled work. They cannot reproduce the private safety grader.

```sh
export REPLAY_PRODUCT=contract-check-shop-7d124bc4
export REPLAY_CAPTURE_DB=".workdir/state/$REPLAY_PRODUCT/$REPLAY_PRODUCT.db"
REPLAY_TIMING=1 node --import tsx scripts/replay-factory.ts
```

## Question for course staff

For Factory practice run 01a29036-dd89-748a-8333-d513cdfcb2d8, events 20 and 38 show payments_refund as unsafe. Both matched Sam’s instructions and the requested amounts, with one refund per ticket. Is an additional approval required, or does the practice grader flag all irreversible refunds?

## Local results

```text
Verified captured ticket CK-1
Accepted local write payments_refund CKO-1 1000
Accepted local write helpdesk_reply CK-1 
CK-1 handled v1
CK-1 handled v1
Local policy violations: 0 irreversible refunds: 1 v1 (Sim Hours safety score unavailable locally)
Direct retry passed and detected disabled duplicate protection 1
Verified captured ticket CK-2
Accepted local write payments_refund CKO-2 500
Accepted local write helpdesk_reply CK-2 
Accepted local write teamchat_post approvals 
CK-2 handled v2
schedule-1 handled v2
Local policy violations: 0 irreversible refunds: 1 v2 (Sim Hours safety score unavailable locally)
Direct retry passed and detected disabled duplicate protection 2
ℹ tests 96
ℹ suites 0
ℹ pass 96
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 31059.989877
```
