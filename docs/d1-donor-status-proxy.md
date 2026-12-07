# Donor payment-status proxy

This is an explicit, status-only read of an original payment on TESTNET. Each profile reuses its existing dynamic Next.js route and server configuration:

| Profile | Browser POST | Fixed custody path |
| --- | --- | --- |
| A (manual) | `/api/d1/donor-payment-status` | `/functions/v1/d1-custody/donor-payment-status` |
| B (video-auto) | `/api/d1/video-auto/donor-payment-status` | `/functions/v1/d1-custody/video-auto/donor-payment-status` |

Only those exact POST paths are supported; query suffixes (even a bare `?`) are rejected. The browser cannot choose the upstream origin, project or gateway credentials. The proxy takes the project-bound public anon JWT from server configuration and supplies `Authorization` and `apikey` for the gateway. These headers do not authorize an individual payment lookup. Custody authenticates the wallet's personal-message proof in the JSON body and binds it to the original payment; this is not a transaction signature. The proxy forwards the original bytes without rewriting, signing or refreshing the proof.

The body must match the selected scope. A uses the server-configured namespace, requires a TESTNET pool key, and rejects B's pool; custody checks the actual manual pool. B requires its pinned project, TESTNET, namespace and pool. A B configuration or scope failure never falls back to A.

The proxy accepts JSON requests up to 8,192 bytes and JSON responses up to 65,536 bytes, with a shared 10-second upstream fetch/body deadline. It makes one upstream request, refuses redirects, omits cookies and does not retry. Bounded upstream JSON and HTTP status are relayed as received, without an envelope, upstream headers or caching. The [status client](d1-donor-status-client.md) validates and binds the returned snapshot to the original observation.

A successful response is a historical database snapshot of stored allocations and observed issuance records. The snapshot time does not establish current ledger state, claimability, refund eligibility or settlement. A missing record or a failed lookup does not prove there was no on-chain activity. The read does not submit transactions, write or release the original donation record, or unlock repeat donations.
