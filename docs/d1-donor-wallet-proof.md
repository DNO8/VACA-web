# Sign an original-payment donor consultation

`signDonorCommand` creates one locally verified personal proof for
`donor_payment_status`. It does not submit a request or establish that the signer
owns the payment: backend authentication and own-payment authorization remain
server-side responsibilities. The separate [donor status client](d1-donor-status-client.md)
uses this proof for one explicit lookup.

## Quick path

```ts
import { signDonorCommand } from '../src/lib/d1/donor-wallet-proof';
import type { SignMessage } from '../src/lib/d1/wallet-proof';

// config: public D1 TESTNET settings; command: exact unsigned donor ten-field object.
// signMessage: injected personal-wallet port, not a transaction signer.
async function authorize(config: unknown, command: unknown, signMessage: SignMessage) {
  return signDonorCommand(config, command, signMessage);
}
```

Use the [donor codec](d1-donor-commands.md) to understand the exact original
`payment_transaction_hash` and decimal-string `payment_operation_id` fields.
An already signed command is rejected; no admin command conversion is involved.
The optional fourth argument is a `D1Clock` returning integer Unix seconds.

## Proof and lifetime guarantees

| Boundary | Behavior |
|---|---|
| Before wallet | Validate frozen configuration and detach/freeze the unsigned command and empty payload. Canonicalize through the donor codec, which also validates its clock. |
| Wallet call | Exactly once after validation, with raw canonical JSON and `{ address: snapshot.wallet, networkPassphrase: Networks.TESTNET }`. No prefix or prehash is sent. |
| Returned proof | Require the expected `signerAddress`; verify Ed25519 over SHA-256 of UTF-8 `Stellar Signed Message:\n` followed by the exact JSON. |
| Encoding | Accept 64-byte Buffer/Uint8Array or canonical 88-character standard base64; return canonical base64 as the eleventh field, `signature`. |
| After awaiting | Revalidate original settings and unsigned snapshot against the clock, including the inclusive ±60-second window. Never renew timestamps or retry. |
| Caller mutation | Original snapshot wins, including changes made by a clock callback or while awaiting. Caller objects are neither frozen nor modified by the adapter. The returned object and payload are frozen. |

TESTNET call options are **not connected-network attestation**. The injected port
has no connected-network lookup. Local verification authenticates these bytes,
not backend acceptance, payment provenance, eligibility or delivery.

## Errors and limits

- `d1_wallet_error`: wallet throw/rejection, nonobject response or non-null `error`.
- `d1_signer_mismatch`: missing or different returned signer.
- `d1_invalid_signature`: malformed/noncanonical proof or failed verification.
- `d1_invalid_config`, `d1_invalid_donor_command`, `d1_stale_donor_command`:
  unchanged configuration/codec validation errors, including post-await expiry.

The helper performs no HTTP, persistence, hold release or financial action.
`tests/d1/donor-wallet-proof.spec.ts` and `tests/d1/donor-wallet-proof-independent.spec.ts`
inject the wallet port and use public deterministic signing fixtures; they do not
establish live wallet or endpoint interoperability.
