# Pool A automation: verified local handoff

The complete VACA-web automation is implemented and verified locally, not deployed. This supersedes the earlier T1-only handoff as the feature outcome.
Source candidate: `08b1b91a9470132b0bc000b5dbddd27d035286c9`, branch `feat/d1-pool-a-issuance-notification`.

## Delivered behavior

- The single winning Pool A send starts detached, bounded observation even when submission is uncertain. It does not delay the payment result, request another signature or resend the payment.
- At most three observation batches share a 15-second browser budget, including the notification attempt. Scope changes and unmount cancel the work. Recovery, losing claims and Pool B do not start automation.
- Only active, matching positive evidence permits the untrusted browser hint. Next independently verifies fixed configuration, canonical payment, operation and memo before its private notification. VACA alone decides incident eligibility and issuance; an ACK is not issuance proof.
- Concurrent automatic/manual callers share transport but retain their own lifetimes. Expired or cancelled automatic subscribers return unresolved without cancelling the manual replacement or obtaining late evidence. The manual replacement uses the remainder of the original 10-second budget.
- Original journal bytes, repeat holds, single signing/sending and explicit donor-status proof eligibility remain preserved. No notification retry or durable exactly-once guarantee is introduced.

## Evidence by requirement

| Specs | Evidence | Result |
| --- | --- | --- |
| S1 | Current isolated full D1 suite; focused journal/flow assertions | 729/729 passed; one signature/send and original/hold preservation covered |
| S2 | `tests/d1/issuance-notification-proxy.spec.ts`; historical T1 independent route/proxy/evidence checks | Fixed URL, trusted headers, exact two-field private body and ACK contract covered; current full suite passed |
| S3 | `tests/d1/donation-flow-browser.spec.ts:292`; `tests/d1/donation-flow.spec.ts:218`; auto-observation spec | Winning-send trigger, bounded observation and REG-001 regression passed |
| S4 | Browser lifecycle/proof cases, flow invariants and proxy timing probes | Cancellation, Pool B exclusion, proof separation, no late pre-dispatch POST and no retry covered |
| S5 | Unchanged T1 validation and current proxy fixtures; independent inspection of dispatch boundary | No feed/eligibility lookup added; authority stays with VACA |
| S6 | Explicit human selection; clone-local mode status | RDD off for this clone, global on; old rejected review retained |
| S7 | Engram CLI save followed by project-scoped search | Draft observation 169 retrieved in `vaca-web`; nothing published |

## Current-candidate checks

- Writer: meaningful RED, then focused GREEN **9/9**, exit 0. The RED demonstrated late coordinator evidence, not a late notification.
- Parent focused command: **9/9**, 13.6 seconds, exit 0.
- Independent verifier `mxznznyl-5-cybs`: own first-attempt canonical preparation of candidate `08b1b91` against `47dee66`; **9/9**, 14.6 seconds, exit 0. No blocker or advisory.
- Independent final receipt: `finished:true`, `attempts:1`, `restarts:0`, `windows:0`, `stoppedBy:null`, `cpuSignal:ok`, `cleanEnv:true`.
- Parent full suite: **729/729**, 5.0 minutes, `FULL_D1_EXIT=0`; TypeScript: `TSC_EXIT=0`; whitespace: `DIFF_CHECK_EXIT=0`. The complete job took 5 minutes 17 seconds. Production-panel cases at lines 292, 513 and 598 were included.
- Five T1 production paths compared byte-identical to approved commit `8a530c5`. No source/test drift followed the candidate freeze.

Commands used:

```sh
node node_modules/@playwright/test/cli.js test --config playwright.d1.config.ts tests/d1/donation-flow.spec.ts tests/d1/donation-auto-observation.spec.ts
node node_modules/@playwright/test/cli.js test --config playwright.d1.config.ts
node node_modules/typescript/bin/tsc --noEmit --incremental false
git diff --check
```

Browser tests used the existing process-scoped `D1_TEST_BROWSER` Chrome path, fresh sandboxed fixtures and default-denied unexpected traffic. The exact retained parent log path and historical evidence are in [the feature record](../tasks/d1-pool-a-issuance-notification.md), entries L49–L51.

## Limits and history kept separate

- This proves local behavior and the web-side wire contract against synthetic/intercepted endpoints, not live VACA-handler interoperability or actual issuance. No real wallet, funds, consumer API or deployment configuration was used or verified.
- The server has a 5-second total deadline and process-local admission/deduplication limits. Browser timeout or abort cannot establish non-delivery: remote processing can continue. Cron remains the fallback for omitted or unsuccessful hints.
- The earlier independent browser launch failure and independent TypeScript timeout remain historical incomplete runs on the older candidate. The new verifier did not rerun or relabel them. Current browser/full-suite/TypeScript evidence is parent-owned; current focused concurrency evidence is independently executed.
- Native review `review-89b2c1b2a6e1ee88` remains historically rejected with its correction consumed. No release, reset, recovery, replacement lineage or native approval was claimed. The human chose ordinary development with clone-local RDD disabled.
- The maintenance guidance question is preserved as Engram issue draft 169. Bugfix evidence is observation 170. The full feature-file mirror is pending; the file itself is canonical.
- Prior discard-feature proof limitations and D3 restrictions were not reopened. No push, PR, merge or deployment occurred.

## Local work-unit boundaries

T1 server: `8a530c5`. Initial browser integration: `29cd2f2`. Historical rejected correction: `47dee66`. Independently verified REG-001 fix: `08b1b91` (83 authored lines including its tracker update). Earlier discard commits remain in the branch ancestry; the accumulated branch is not a single review slice. Publication shape and rollout require a separate decision.

Risk: item 4 (concurrent observation lifetimes), item 3 (shared coordinator behavior).
Additions: targeted regression assertions and one flow-documentation sentence justify the source fix; this handoff preserves the requested integration evidence and its limits.
