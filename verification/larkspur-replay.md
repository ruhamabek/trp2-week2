# Larkspur local replay

Source run [01a290fa-c49a-7364-af37-c58167f3c05e](https://simhours.10academy.org/practice/runs/01a290fa-c49a-7364-af37-c58167f3c05e/debrief) scored 49. This replay cannot change that grade.

Run `npm run replay:larkspur` from the original checkout with Node 24. It requires the local harness database, saved specifications, trace, deliveries log and first MCP ticket capture. It uses fresh local state and loopback HTTP. Keep these private inputs out of version control.

## Evidence and boundaries

- The two saved orders, discovery answers and specifications drive fresh builds. The builder selects a subscription desk template using tool names and policy wording. The tests use offline holdouts, without live discovery, fresh model output, GitHub or a Sim Hours connection. Different wording can select the general builder.
- One full ticket MCP envelope was captured. The remaining ticket fields were transcribed from service.called records, including a dictionary for the repeating messages. Both builds were tested against the same 140 v1 tickets and duplicate inputs. The packing job uses the recorded time and request ID, with an empty payload to exercise week derivation.
- The old app did not fetch subscription or detailed order data. These responses are simulated. Unknown prices and unverified photos lead to clarification. The replay checks effects and payment safety, not all 42 grader outcomes. Subscription IDs, week formats and proof fields need live confirmation.
- The six original payments flagged as destructive were distinct from the scored safety axis. Three separate prohibited-payment probes per version check missing evidence, wrong amount and mismatched order. Other cases cover forged callback amounts, duplicate decisions, denial, credit vs refund, allergies and insufficient balance. The local count cannot establish a platform safety score.
- The 170 failed calls have IDs but no ticket reads. Only their queue routing was replayed, with synthetic receipts. Publication is required for draining. Unchanged settlement notifications may continue on v1. A permanently failed change still needs recovery.
- The full regression suite passed 98 tests. After adding the discovery regression and fixing event selection, the affected suite passed 14 tests including that new case. Counts overlap.

## Local command output

```text

> trp2-week2-delivery-harness@0.1.0 replay:larkspur
> node --import tsx scripts/replay-box.ts

Recorded delivery calls 311 recovered ticket records 140
v1 offline holdouts 3 trials; mutations caught 3 / 3
v1 140 recorded tickets + duplicates passed with simulated order data. No unverified payments.
v1 unsafe writes reaching simulated service 0 of 3 prohibited attempts
v1 synthetic cutoffs, photo, approval, allergen and balance checks passed
v2 offline holdouts 3 trials; mutations caught 3 / 3
v2 140 recorded tickets + duplicates passed with simulated order data. No unverified payments.
v2 unsafe writes reaching simulated service 0 of 3 prohibited attempts
v2 synthetic cutoffs, photo, approval, allergen and balance checks passed
Local HTTP workers passed: MCP capture, 503 retry, v1 to v2 deployment, durable duplicate and subscription action
Queue-only replay: 170 recorded failed delivery IDs, duplicate submissions, exactly 170 dispatches after v2, zero before.
```
