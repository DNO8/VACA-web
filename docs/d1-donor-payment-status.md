# Stored donor payment-status snapshot (v1)

`parseDonorPaymentStatus(value: unknown, config: D1Config, evidence: DonationEvidence): DonorPaymentStatusSnapshot`
validates a materialized JSON value against the original accepted donation observation. It returns a
detached readonly snapshot or throws `d1_invalid_donor_payment_status`. The DTO has no incident,
original donation request ID, HTTP correlation ID, admin receipt or issuance-presence envelope.

- Version `1`, TESTNET, configured namespace and pool must match. The exact payment hash,
  decimal-string operation ID, donor, native or issued asset, amount and confirmation time must
  match the observation. The deadline is exactly confirmation plus 300 seconds in canonical UTC seconds.
- Allocations contain zero to 100 strictly ascending lowercase UUIDs. A row's request ID identifies
  that allocation; it need not match the donation request ID. Positive amounts have seven decimal
  places; the sum cannot exceed the original gross amount. All amount comparisons use integer stroops.
- `not_recorded` has neither a transaction hash nor a balance ID; `failed_observed` has an issuance
  transaction hash but no balance ID; `succeeded_observed` has both. An issuance transaction hash
  is not the original payment hash.
- The exact snapshot labels are `kind: 'stored_allocations'` and
  `completeness: 'all_stored_allocations'`. `readAt` is database snapshot time, not ledger freshness
  or current claimability. Zero rows and `not_recorded` do not prove absence of chain activity.

Use the [status client](d1-donor-status-client.md) for the bounded HTTP/UTF-8/JSON boundary. The
validator does not observe Horizon, authenticate restored evidence, make financial decisions, or
change recovery or repeat-donation restrictions.
