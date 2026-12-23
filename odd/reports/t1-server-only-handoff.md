# Partial delivery: Pool A server capability only (T1)

This local handoff identifies an existing server capability for separately authorized integration. It does not deliver automatic notification: T1 adds no browser caller, automatic observer, or new `Comprobar`-triggered hint. T2 depends on T1, not the reverse. S3 is not delivered, and the full feature remains incomplete.

## Source to evaluate

| Reference | Git object |
| --- | --- |
| T1 server-only candidate | `8a530c5ff58489de8f2149b9b0641b5c04bfc737` |
| T1 direct parent | `fe03014f27199d608c148698b6bac6fd553eea75` |
| Current corrected HEAD (includes T2; **not** the T1-only candidate) | `47dee66ae0ab4476e2a0aa5c623c7e1523f5360e` |

T1 changes exactly these eight paths relative to its direct parent:

- `docs/d1-issuance-notification.md`
- `odd/tasks/d1-pool-a-issuance-notification.md`
- `src/app/api/d1/confirm-payment/route.ts`
- `src/lib/d1/donation-evidence.ts`
- `src/lib/d1/donation-transaction.ts`
- `src/lib/d1/issuance-notification-server.ts`
- `src/lib/d1/server-proxy.ts`
- `tests/d1/issuance-notification-proxy.spec.ts`

T1 inherits the prior unsigned-draft discard work and its recorded independent-verification limits. The recorded local `main` (`fe4f129a3720e66c3fb7be80eac914380cb810ab`) does not contain T1's base. The ancestry query returned 1 for “not an ancestor,” not for an application test failure. Earlier discard-branch publication did not merge it into `main` or authorize publication here. No transplant onto `main` was evaluated; it would be a different, unverified tree.

## Server contract (S1, S2, S4, S5)

Contract source: `docs/d1-issuance-notification.md` as committed in T1, not the current browser-flow docs.

`POST /api/d1/confirm-payment` accepts an untrusted Pool A hint as `application/json`, at most 1024 bytes, with exactly three strings and no duplicate keys, query, or fragment:

| Public field | Required format |
| --- | --- |
| `transaction_hash` | 64 lowercase hexadecimal characters |
| `operation_id` | Exact Horizon `op.id`: positive decimal, 1–19 digits, no leading zero |
| `incident_id` | Candidate ID: 1–256 printable ASCII characters, no leading or trailing whitespace |

Next accepts no client XDR, project, network, pool, namespace, destination, or credentials. It reads the fixed Pool A custody configuration and verifies the canonical successful transaction, exact sole native payment, ledger, and configured destination directly at `https://horizon-testnet.stellar.org`. The D1 memo must match the candidate ID. Next does not use a feed or `donor-payment-status`, or look up incident existence or eligibility. VACA alone resolves and authorizes the incident and independently verifies the payment before preparing issuance.

| Server-only prerequisite | Required format or role |
| --- | --- |
| `D1_CUSTODY_SUPABASE_URL` | Fixed Pool A project origin `https://<project-ref>.supabase.co`, optional trailing slash |
| `D1_CUSTODY_ANON_KEY` | Existing project-bound anon JWT for gateway `Authorization: Bearer` and `apikey` headers |
| `D1_CUSTODY_NAMESPACE` | Existing lowercase Pool A namespace UUID |
| `D1_ISSUANCE_NOTIFICATION_TOKEN` | Independent 32-byte token in canonical unpadded base64url, sent as `x-d1-notification-token`; no public variant or fallback |

Only verified evidence permits one HTTPS `POST` to `/functions/v1/d1-custody/internal-issuance-notify` on the configured project. Its exact JSON body contains only the verified `transaction_hash` and `operation_id` in the formats above, at most 1024 bytes, with no duplicate keys, query, or fragment. It sends no cookies and follows no redirects. Only HTTP 200 with exact `{"ok":true}` and `Cache-Control: no-store` is an acknowledgment. That is **not** eligibility, issuance, settlement, or a Claimable Balance. The public response does not relay upstream headers or error details.

Invalid input, missing or invalid configuration, or unverified evidence sends no hint. Rate limits, timeouts, and notification failures are not reported as success; the server does not retry the private request after an error or uncertain timeout. The five-second total budget covers reading, verifying, and forwarding. Each process admits up to 24 requests per rolling 10 seconds and four concurrent requests, suppresses duplicate in-flight hashes, and suppresses re-forwarding for 10 seconds after a private attempt even if its acknowledgment was lost. This is neither durable nor distributed exactly-once delivery; VACA's durable claim and compare-and-set remain the correctness backstop.

The route does not ask for a signature, sign, send or resend a payment, or modify the retained donation or hold. Pool B is out of scope. The contract leaves omitted or failed hints to the independent cron fallback; no real receiver or cron execution was verified for this handoff.

## What was verified, and what was not

- **Historical T1 verification:** 37 independent tests passed plus TypeScript; parent checks recorded 725/725 tests, TypeScript, and a diff check. Native review `review-729350aaac65605e` was approved, acknowledged, and consumed for its recorded candidate only. This handoff does not transfer that approval to another tree.
- **Source-map evaluation (tracker L38):** Git objects confirmed the direct parent and eight-path delta. The five production paths match between T1 and corrected HEAD, but the trees are not interchangeable. The T1 confirmation search found only the static route and server implementation; `donation-auto-observation.ts` was absent. This records source scope, not fresh application verification.
- **T2 remains separate:** `review-89b2c1b2a6e1ee88` escalated after REG-001; its one correction was consumed, and no supported continuation was available. The human's three browser checks and TypeScript pass on corrected HEAD are not new T1 proof, canonical verifier receipts, authorization to continue, or a waiver of REG-001.

No application tests, live calls, or native review were run for this handoff. It authorizes no code extraction, transplant, integration, publication, deployment, or native authority change, and claims no automatic-notification completion. Any future integration requires its own authorization and applicable verification and review.
