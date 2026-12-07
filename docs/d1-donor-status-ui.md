# Check the stored status of an original donation

## User path

1. Recover the retained original in the selected D1 profile and connected wallet.
2. Select **Explicitly check original payment**. A successful check supplies the original transaction hash and its decimal-string operation ID. A hash-only claim or restored report does not enable the status button.
3. Select **Check my donation status**. Freighter signs one personal message, not a transaction. There is no automatic lookup, signature renewal or retry.
4. Read the stored allocation and issuance history. The displayed UTC time is the database snapshot time, not a current ledger observation.

A/manual and B/video-auto keep their existing independent scopes. The new action uses the [signed client](d1-donor-status-client.md), [same-origin proxy](d1-donor-status-proxy.md), and [exact original-bound response validator](d1-donor-payment-status.md). It does not call the administrator `/issue` route or perform another Horizon observation.

## What the result means

| Display | Meaning |
| --- | --- |
| No stored allocations | The snapshot contains none; this is not proof of no Stellar activity. |
| No recorded issuance outcome | No stored validated outcome; this is not proof that nothing was submitted. |
| Failed issuance observed and recorded | Historical failed outcome. |
| Successful issuance observed and recorded | Historical successful outcome and balance ID, not current availability or claimability. |
| Lookup unavailable | The original remains unchanged. An explicit later lookup may be attempted, but there is no automatic retry. |

Allocation request IDs are distinct from the original donation request ID. Issuance transaction hashes are distinct from the original payment hash. Amounts remain exact decimal strings.

**No result releases the original, enables another donation, proves beneficiary delivery or establishes refund/settlement eligibility.** The original deadline is unchanged. No journal writer, reset, resolution or financial fallback is added.

## Isolation and accessibility

- Only the existing successful explicit-observation branch supplies the in-memory eligibility marker. Recovery, reload, another action or context change clears it.
- The existing in-flight guard locks competing wallet/profile/vote actions during the message prompt and lookup. Layout cleanup cancels the pending lookup and releases its parent UI locks at a wallet, incident, profile change or unmount, before passive cleanup. The production section's context key removes completed history immediately; late completions cannot update the new panel. This read has its own controller and does not change the financial flow's cleanup.
- Lookup failure has its own focused alert; it does not enter the financial recovery branch or erase the original.
- The renderer uses named sections, a semantic button, contextual help and a separate named live status. Untrusted text is rendered through React, never HTML injection.

## Offline verification

The public client/proxy integration uses synthetic keys and an injected backend-shaped response; it is not a deployed-backend test. Browser tests mount the real panel with fake financial/configuration/status ports and assert unchanged original/journal counters, explicit observation, both profiles, errors and late completions. Separate client tests cover the real proof and transport implementation.

```sh
node node_modules/@playwright/test/cli.js test -c playwright.d1.config.ts tests/d1/donor-status-integration.spec.ts tests/d1/donor-status-view.spec.ts
# Requires an already-provisioned sandbox-capable Chromium and its public runtime paths:
node node_modules/@playwright/test/cli.js test -c playwright.d1.config.ts tests/d1/donation-flow-browser.spec.ts
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

The browser harness intercepts navigation locally, blocks unexpected requests and uses real IndexedDB for the separate retained-journal regression. It does not load Next configuration or environment files, connect a real wallet or execute a financial request. Live gateway configuration and deployed interoperability remain separate acceptance scopes.
