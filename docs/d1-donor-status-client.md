# Explicit donor payment-status lookup

`lookupDonorPaymentStatus({ config, evidence, profile, signMessage, signal, clock?, fetcher?, timeoutMs? })`
accepts `DonorStatusLookupInput` and returns `Promise<DonorStatusLookupResult>`. Call it only from an
explicit status action with a newly accepted live `DonationEvidence` from the original-payment
observation. The consumer owns incident, retained request, wallet and panel-context binding and
aborts/discards work when that context changes. A retained hash alone is not sufficient.

The client uses the [donor wallet proof](d1-donor-wallet-proof.md): the wallet sees a personal
message, not a transaction, and the original clock window is rechecked after signing. Context
cancellation settles even while the wallet is pending; late approval cannot send a request. Human
approval does not consume the network budget.

One signed JSON POST goes to `/api/d1/donor-payment-status` (A/manual) or
`/api/d1/video-auto/donor-payment-status` (B/video-auto). There are no credentials, redirects,
cache, retries or automatic proof renewals. The default and maximum fetch-plus-body budget is
5 seconds, and the JSON response is limited to 65,536 bytes and decoded as strict UTF-8.
A monotonic deadline is checked at fetch/body completion and before returning a result, so a
delayed timer cannot admit an overdue response. The timer still interrupts stalled I/O.

| Result | Meaning |
|---|---|
| `{ status: 'available', snapshot }` | HTTP 200 and an exact [stored donor snapshot](d1-donor-payment-status.md) matching the original. |
| `{ status: 'cancelled' }` | Caller context was aborted. |
| `{ status: 'unavailable', code? }` | Lookup did not yield a usable snapshot; this includes wallet denial, proof expiry, HTTP and transport failures. |

The optional `DonorStatusErrorCode` exposes only allowlisted status/code pairs
(`invalid_request`, `invalid_signature`, `stale_request`, `method_not_allowed`,
`donor_payment_unavailable`, `not_found`, `custody_unavailable`). Arbitrary response or wallet
error text is not returned. No unavailable result proves nonexistence, refund eligibility or
settlement. This lookup cannot update the journal, act on funds, or unlock repeat donations.
