# First successful synthetic rehearsal

Run `npm run replay:friday -- verification/polar` from the project root. This archive predates the practice probe and stricter mutation checks. Both releases passed the scenario assertions, including independent counts of the simulated writes. The generated holdouts caught 3 of 3 mutations for V1 and 1 of 3 for V2. One V2 mutation targeted a comment and the generated duplicate test did not count real calls. Later harness changes target executable comparisons and reject placeholder counts. The original mutation reports remain here unchanged. RESULTS.md is regenerated from the archived records.

The test used a fresh local Git remote, an in-process Relay dispatcher, scripted people, real model calls, and a local MCP server. No live Sim Hours attempt or GitHub push was involved. The saved tests exercise the built products offline. Rebuilding with models may produce different results.
