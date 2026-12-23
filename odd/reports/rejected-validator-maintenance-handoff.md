# Rejected-validator disposition: maintenance authorization handoff

**Status: local draft only; not filed upstream and not an authorization.** A native review stopped after its targeted validator rejected a bounded correction. Read-only inspection identifies a matching disposition plan, but the installed client does not expose a confirmation/execution path for that disposition. We could not locate a documented local acquisition procedure for the required maintainer binding.

This is a request for maintenance guidance, **not a confirmed provider defect**. The validator's rejection remains valid. Preflight explicitly does not emit an authorization template; its absence alone is not a defect.

**Subsequent owner decision:** the human explicitly disabled RDD only for the consumer clone and authorized continuing ordinary development with independent verification. Native mode status confirmed clone-local off/global on. No disposition, reset, recovery, new lineage or approval of the rejected review occurred. The documentation question remains open, but it no longer blocks ordinary work under that chosen policy. A privacy-safe issue draft is stored in Engram observation169 (project vaca-web); it has not been filed upstream.

## Requested clarification

Please identify the supported procedure and exact format for a maintainer to personally authorize this selected rejected-validator disposition using `gentle-ai.review-disposition-authorization/v1`. Clarify whether this is intentionally a maintainer-only native CLI operation or has a compatible client confirmation path. The earlier nine-line inference was not established for this disposition: the versioned documentation places that requirement under Historical Alias Quarantine, a different procedure.

The requested procedure must preserve the rejected verdict and consumed correction. Releasing active authority must not imply approval, another correction allowance, an automatic review restart, or permission to publish the consumer changes.

## Observed environment

| Item | Evidence |
| --- | --- |
| Client package | Gentle Pi 5.4.0, identified from the inspected installed package |
| Mirrored provider contract | Bundle 1.7.0; this is not evidence of the installed native CLI build |
| Native integration contract | `gentle-ai.review-integration/v2` |
| Native CLI build | A later read-only version probe reports `gentle-ai 4.2.0` (stable-channel build string). The native build at the original rejection was not recorded; do not infer it from the client or mirror version |
| Platform | Windows; architecture not captured |
| Consumer scope | Local-only work; repository identity and machine paths omitted |

## What happened

1. The original review offered one bounded correction. The correction was submitted within its limit.
2. The targeted validator reported `original_criteria.passed: true` and `correction_regression.passed: false`, identifying `REG-001`.
3. Bound native STATUS returned `state: escalated`, `action: stop`, reason `native_stop_required`, and escalation cause `targeted_validator_rejected`.
4. Client `gentle_review` with operation `repair` returned `repaired: false` and `compact_authority: "immutable-untouched"`. No repair was performed.
5. The offered read-only repair preflight enumerated a successor-only disposition selector. Its lineage and revision exactly matched the bound STATUS.
6. Only after that match, native repair help was consulted and preflight was repeated with that selector. It returned a plan digest and authority inventory revision, but no authorization binding or template.
7. A bounded read-only client API inspection found no supported facade route for confirming or executing this selected disposition. No alternative recovery operation was attempted.

The human authorized inspection and continuation through the supported native procedure. That ordinary approval was not substituted for an exact maintainer binding.

## Captured native evidence

These identifiers describe the observed state, not standing permission. Refresh and validate them through the provider's supported procedure before any maintenance action.

```json
{
  "lineage_id": "review-89b2c1b2a6e1ee88",
  "authority_revision": "sha256:504610bd57f30f5068d84a98ccaff0ab8a96982d3099a3b467e0211019726e48",
  "state": "escalated",
  "reason_code": "native_stop_required",
  "escalation_cause": "targeted_validator_rejected"
}
```

Selected preflight returned the following bounded provider inputs:

```json
{
  "required_inputs": [],
  "disposition_provider_inputs": {
    "plan_digest": "sha256:a2fe0b975b95cec30a693a4d491263539d5c397f5fb36f8e1f094c2ed524ecb0",
    "authority_inventory_revision": "sha256:68e069ae80203c8fdccd19b52f09b73169d858a455b08539b170c4697b6aba49"
  }
}
```

The assessment reported `status: unsupported`, one compact lineage, zero conflicts and zero generic eligible candidates, while returning the selected disposition provider inputs. These fields are recorded together; neither `required_inputs: []` nor the disposition inputs were interpreted as execution permission.

Native repair help states that rejected-validator disposition preserves the verdict and consumed correction and releases active authority without approval or automatic restart. Help lists two authorization surfaces: `authorization` for eligible leaf disposition plans, and a nine-line LF-only `maintainer-authorization`. The [v4.2.0 published guidance](https://raw.githubusercontent.com/Gentleman-Programming/gentle-ai/v4.2.0/docs/review-authority-threat-model.md) requires actor, reason and an exact digest/inventory-bound `gentle-ai.review-disposition-authorization/v1` binding through the existing repair inputs for rejected-validator disposition; it places the nine-line requirement under Historical Alias Quarantine instead. Do not conflate the two procedures or derive this binding from the other format. The retrieved v4.2.0 guidance does not specify the exact binding format, a complete execution invocation or a separate acquisition step. The [current unversioned main recipe](https://raw.githubusercontent.com/Gentleman-Programming/gentle-ai/main/docs/review-authority-threat-model.md) explicitly requires `repository_binding`, which the captured preflight did not return; that recipe must not be adapted to fill this gap. No compatible template or relevant published stable fix was found in the bounded search; that is not proof none exists elsewhere. No authorization values have been invented.

## Installed client interface findings

The references below are package-relative locations, not consumer source or machine paths.

| Surface | Observed behavior | Reference |
| --- | --- | --- |
| Facade `repair` | Accepts lineage/workspace selection, rejects `input`, reads status, and leaves compact-v2 authority untouched; no approval UI or native disposition mutation | `extensions/gentle-ai.ts:11813-11825` |
| Facade `recover` | Uses a distinct six-field successor-creation procedure and its own fresh confirmation; it does not authorize this selected rejected-validator release | `extensions/gentle-ai.ts:8767-8770,11715-11807` |
| Native STATUS decoder | Recognition of the `review.repair` operation name is not a maintenance execution handler | `lib/native-review-cli.ts:1370-1385` |
| Mirrored orchestration contract | Treats `native_stop_required` as terminal; procedures for other named stops do not establish a binding-acquisition route for this case | `contracts/review-provider-contract-mirror/v1.7.0/bundle/orchestration/pi.md:56-60` |

These observations establish the installed client's limitation. They do not establish that the native provider lacks a maintainer procedure elsewhere or identify an upstream root cause.

## Minimal inspection sequence

Starting from an existing canonical rejected-validator terminal:

1. Inspect the bound lineage through the supported client STATUS interface.
2. Run only the provider-offered read-only repair preflight.
3. Match its successor lineage and revision to bound STATUS before consulting repair help.
4. Repeat preflight with that exact selector and inspect its provider inputs.
5. Determine the documented human authorization path for the selected plan; stop if the required binding or supported interface is unavailable.

This sequence is descriptive, not executable command authorization. It does not create a failing review, rerun a validator, release authority, or restart a correction cycle.

## Preserved state and limits

- The rejected lineage remains stopped; no release, reset, recovery, replacement lineage, or automatic review restart was performed.
- Consumer code and its committed candidate were preserved during maintenance inspection. No application source or installed package was modified to work around the stop.
- Unused correction-line headroom was not treated as permission for another correction attempt.
- Consumer test successes do not override the native rejection. Separate consumer verification gaps are outside this maintenance question and remain recorded separately.
- No actor, reason, authorization payload, credentials, environment values, raw command arguments, machine paths, private project identity, consumer source, or diff is included here.
- No upstream issue search, creation, comment, label change, publication or deployment was performed. No duplicate or published-fix determination has been made.

## Handoff checklist

- [x] Record the native rejection without disputing or overriding it.
- [x] Match the read-only disposition selector to the bound lineage and revision.
- [x] Record the selected provider inputs and installed facade limitations.
- [x] Separate observed facts from missing documentation and unconfirmed root cause.
- [ ] Obtain the provider-documented authorization procedure or supported client interface.
- [ ] Obtain the maintainer's actual inputs and explicit assent to the exact binding.
- [ ] Refresh native state and follow only the resulting supported continuation.

**Next step:** a maintainer supplies the documented authorization procedure or compatible supported interface. This draft is not itself the required binding. Any external filing requires separate consent and a fresh privacy/duplicate review; any maintenance mutation requires its own exact native authorization.
