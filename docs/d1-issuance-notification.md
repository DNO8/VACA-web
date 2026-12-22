# Pool A payment confirmation hint (server only)

`POST /api/d1/confirm-payment` checks a Pool A payment on Stellar Testnet and sends a private hint to VACA only if the evidence agrees. `200 {"ok":true}` acknowledges receipt of the hint, **not** incident eligibility, issuance, settlement, or a Claimable Balance. The [Pool A browser flow](d1-first-donation-flow.md#pool-a-background-check) calls this route after a positively observed winning send; Pool B and recovery do not call it.

## Public request

Send `application/json` with exactly these three string fields (no duplicate keys, query or fragment; at most 1024 bytes):

| Field | Format |
| --- | --- |
| `transaction_hash` | 64 lowercase hex characters |
| `operation_id` | Exact Horizon `op.id`: positive decimal, 1–19 digits, no leading zero |
| `incident_id` | Exact candidate incident ID: 1–256 printable ASCII characters, no leading or trailing whitespace |

The route takes no client XDR, project, network, pool, namespace, destination, or credentials. It reads the technical Pool A configuration from the configured custody project and checks a canonical successful transaction, its sole native payment and its ledger directly at `https://horizon-testnet.stellar.org`. The D1 memo must match the candidate ID. Next does not use a feed, check incident existence or eligibility, or use `donor-payment-status`. VACA alone resolves and authorizes the incident and independently verifies the payment before preparing any issuance.

## Private hop and configuration

Configure the following on the server only; there is no `NEXT_PUBLIC_` token or fallback:

| Name | Format |
| --- | --- |
| `D1_CUSTODY_SUPABASE_URL` | Pool A project origin `https://<project-ref>.supabase.co`, optional trailing slash |
| `D1_CUSTODY_ANON_KEY` | Existing project-bound anon JWT for the `Authorization: Bearer` and `apikey` gateway headers |
| `D1_CUSTODY_NAMESPACE` | Existing lowercase Pool A namespace UUID |
| `D1_ISSUANCE_NOTIFICATION_TOKEN` | Independent 32-byte token, canonical unpadded base64url, sent as `x-d1-notification-token` |

The server sends one HTTPS POST to `/functions/v1/d1-custody/internal-issuance-notify` on that project. Its JSON body contains **only** the verified `transaction_hash` and `operation_id`, at most 1024 bytes. It sends no cookies, follows no redirect, and never retries. Only HTTP 200 with the exact JSON object `{"ok":true}` and `Cache-Control: no-store` is an acknowledgment. The browser receives a fresh no-store response, never upstream headers or error details.

## Limits and failure behavior

Each process admits at most four concurrent requests and 24 requests per rolling 10 seconds, with a five-second total deadline for request reading, verification, and forwarding. It suppresses in-flight work for the same transaction hash and does not forward the same hash for 10 seconds after a private attempt, even when its acknowledgment was lost. These in-memory limits trust no caller IP header and do not coordinate across instances, serverless workers, resets, or restarts. VACA's durable claim and compare-and-set remain the financial correctness backstop.

Invalid input, configuration, or evidence produces no private POST; timeout, rate-limit, or notification failure is not reported as success. The route does not sign, submit, retry payment, or modify the retained donation or hold. If a hint is omitted or fails, the independent cron remains the fallback. Pool B is not part of this route.
