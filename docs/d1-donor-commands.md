# Offline donor command codec

`src/lib/d1/donor-commands.ts` validates already-materialized donor command objects and produces canonical unsigned JSON. This is the offline codec for the [signed donor lookup](d1-donor-status-client.md), **not an authenticated donor endpoint**. It performs no IO, signing, proof verification, wallet interaction, storage mutation or retry.

## Public API

```ts
validateDonorCommand(config: unknown, command: unknown, clock?: D1Clock): DonorCommand
canonicalDonorUnsignedJson(config: unknown, command: unknown, clock?: D1Clock): string
```

- `DonorCommand` is the readonly unsigned ten-field shape below. Validation accepts only that shape and returns a frozen detached root with a frozen detached empty payload; caller objects remain untouched and unfrozen.
- `SignedDonorCommand` adds readonly `signature: string`. Canonicalization accepts either exact unsigned ten fields or signed eleven fields. Signed input must have canonical standard base64 encoding of exactly 64 bytes; decode/re-encode equality rejects noncanonical pad bits. **Encoding acceptance is never authentication**, even for all-zero bytes.
- Both APIs reuse `validateD1Config` and the Unix-seconds `D1Clock` type without changing existing commands, action semantics or operation-ID bounds.

## Exact input contract

Root and payload must be ordinary or null-prototype objects with only the required own enumerable data properties. Arrays, custom prototypes, accessors, symbols and hidden properties are rejected without invoking getters. This boundary assumes materialized plain data, not executable objects such as proxies.

| Field | Required value |
|---|---|
| `version` | Integer `1` |
| `network` | `"TESTNET"`, matching validated config |
| `namespace` | Canonical lowercase UUID, matching config |
| `pool` | Canonical checksum-valid Stellar `G` public account, matching config's `pool_public_key` |
| `action` | `"donor_payment_status"` |
| `payment_transaction_hash` | Exactly 64 lowercase hexadecimal characters |
| `payment_operation_id` | String, canonical positive decimal without leading zero, `1` through `9223372036854775807`; compared with `BigInt`, never `Number` |
| `timestamp` | Nonnegative safe-integer Unix seconds, within inclusive ±60 seconds of the clock |
| `payload` | Exactly empty plain object `{}` |
| `wallet` | Canonical checksum-valid Stellar `G` public account |

No whitespace trimming, case conversion or coercion occurs. Trailing newlines are invalid. Signed-form `signature` cannot contain whitespace, base64url characters, incorrect padding, noncanonical pad bits or a decoded length other than 64 bytes.

The default clock is `Math.floor(Date.now() / 1000)`. An injected clock is called once after command data is snapshotted; caller mutation during that call cannot change validation or canonical bytes. Clock results must also be nonnegative safe-integer seconds. A throwing clock fails closed with `d1_invalid_donor_command`. Neither API generates an identity or refreshes a timestamp for a retry.

## Canonical bytes and errors

Canonicalization validates the corresponding exact shape, removes **only** top-level `signature` when present, sorts top-level keys using JavaScript `.sort()`, then uses compact `JSON.stringify` on the parsed values. It adds no LF. The payload is necessarily empty; there is no arbitrary nested data or additional size limit. Equivalent parsed escaped names/values produce identical canonical bytes.

| Error | Meaning |
|---|---|
| `d1_invalid_config` | Shared configuration validation failed; checked before command validation |
| `d1_invalid_donor_command` | Wrong command shape, constants, scope, scalar encoding/range or payload; also invalid/throwing clock |
| `d1_invalid_signature` | Exact signed shape has malformed signature **encoding**, not a cryptographically invalid proof |
| `d1_stale_donor_command` | Otherwise valid command timestamp is more than 60 seconds from a valid clock |

Shape/scalars are checked before signed encoding, then clock/freshness. No mapping to backend HTTP errors is defined here.

## Deliberate boundary

There is no raw JSON parsing API. This codec cannot detect duplicate keys already discarded by `JSON.parse`, invalid UTF-8 or an oversized raw request. A separate backend raw boundary must enforce the 8192-byte UTF-8 cap, fatal decoding and all-depth duplicate detection including escaped-equivalent names. Parsed-escape equivalence tests are not evidence of raw duplicate rejection.

The codec makes no claim about signature creation, verification, provenance, admin membership, payment ownership or eligibility. See the separate [wallet proof](d1-donor-wallet-proof.md), [client](d1-donor-status-client.md) and [response validator](d1-donor-payment-status.md) for their boundaries.

## Review and checks

`tests/d1/donor-commands.spec.ts` and `tests/d1/donor-commands-independent.spec.ts` exercise exact shape, pre-clock snapshotting, signature encoding and canonical bytes through the public functions, using deterministic public account data and the Node-side `playwright.d1.config.ts`.
