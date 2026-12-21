# Donation journal: one active original, with discard for proven-new drafts

Journal v3 preserves the v2 scope and history contract. Only a new draft that
has never reached the wallet can be discarded. Legacy v1/v2 rows stay unchanged
and are never marked safe to discard. There is no resolution writer or release
API for a signed or claimed payment.

## Storage contract

| Surface | Exact definition |
| --- | --- |
| Database version | `3`; older clients cannot reopen after upgrade; higher versions fail closed |
| `donations` | Existing `requestId` key path, no auto-increment; unchanged record envelopes |
| `donations.scope` index | Key path `scope`, nonunique, not multi-entry; retains all history |
| `scopes` | Key path `scope`, no auto-increment, no indexes; `{scope, requestId, active}` |
| `resolutions` | Key path `requestId`, no auto-increment, no indexes; `{requestId, evidence}` |
| `drafts` | New in v3, key path `requestId`, no auto-increment or indexes. `{requestId, previous}` retains the prior resolved owner UUID (or `null`) while eligible; `previous: 'discarded'` reserves only the discarded UUID. |

`openDonationJournal` returns `DonationJournalV3`, extending the existing journal
interfaces. `read`, `saveSigned`, `claimSubmission`, exact-byte guards and the
immutable donation envelopes retain their prior semantics. `readScope(scope)`
returns a frozen `{record, active, resolution}` view (including an independently
frozen record), adds `discardable: true` only for an eligible owner, or returns
`null` for a truly absent scope. All related reads use one readonly transaction and publish only after
completion. `readResolution(requestId)` returns exact opaque evidence or `null`,
validating the associated record and scope history in that same transaction.
The existing 1,048,576-character payload limit applies to evidence; this is not
JSON parsing, signature verification, ledger observation, or settlement authority.

A v1 upgrade must validate the exact old schema and every record/key, retaining
all original records and making every old scope active/unresolved. A late bad
row, request error or abort must roll back both data and schema. The old unique
scope index becomes nonunique only inside that same versionchange transaction.

Acquisition reuses an active owner across connections. An inactive latest pointer
requires a claimed record and its matching resolution before a fresh UUID can
become owner. Reusing a historical UUID returns only its original matching
record; it never reactivates that record or replaces the latest pointer.
Missing/corrupt ownership with existing history, wrong linkage, or contradictory
resolution state fails closed with `d1_journal_invalid_record`. Every historical
predecessor must also be claimed with matching evidence; a forged latest pointer
cannot hide an unresolved record. This scans the scope's history rather than
assuming a pointer alone proves safety. Acquisition writes the donation and
pointer atomically, returning only after transaction completion.

## Discard and the wallet fence

- Acquisition marks a newly stored owner in the same transaction; v1/v2 upgrades create the draft store empty. The v3 version boundary ensures an already-open v2 tab must close before v3 can create such a draft.
- Before calling the wallet, `beginSigning` verifies the active scope, UUID and exact unsigned snapshot and commits removal of the proof. After a wallet error, reload or crash, the same original remains available for recovery but is no longer discardable. The wallet promise runs outside IndexedDB.
- `discardDraft` requires that same active owner, snapshot and surviving proof in one read-write transaction. It deletes only the draft, restores the exact prior resolved pointer or removes the otherwise empty hold, and reserves the discarded UUID. Stale actions can't recreate that UUID or remove the replacement. No resolution is created or changed.

Arguments retain the existing bounded scope/UUID/payload rules and sanitized
`d1_journal_invalid_argument` errors. Aborted operations return
`d1_journal_storage_error`; failed upgrades return `d1_journal_open_failed` only
after the native request reports rollback. Blocked opens remain rejected even
if a later event arrives; versionchange closes old connections.

## Parent verification handoff

With the already-authorized browser environment supplied by the parent:

```sh
node node_modules/@playwright/test/cli.js test --config=playwright.d1.config.ts tests/d1/donation-journal-v2.spec.ts --max-failures=0
```

The real Chromium fixture transpiles the standalone journal module. The discard
race tests call the production coordinator with two independent browser journal
connections and synthetic account/wallet ports. Native writes create only legacy,
resolved or corrupt fixtures; teardown deletes only that test's database.
Thin fault boundaries preserve native requests/transactions for migration abort,
request-error, late-success cleanup, and readonly completion checks. Native
snapshots are limited to rollback/version checks when the new opener rejects.

The original 13 journal tests retain every assertion; after RED their sole
unsupported-version fixture advanced from `2` to `3`. The V2 late-success test
registers its terminal observer after the production success handler, avoiding
a microtask checkpoint before cleanup without weakening the close-count check.
No committed test reads Git history. Resolution writing, actual user databases,
real wallets and financial actions remain outside the isolated checks.
