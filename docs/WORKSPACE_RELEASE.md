# Workspace release context

Generated: 2026-11-26T15:22:26.658Z
ok: false
decision: BLOCKED: present peer artifact is red or inconsistent
sourceFingerprint: `95f453fb34dfda3347f94c014b07319705856f685b2c2cfcee7bdabd46c09534`
gm HEAD: `undefined`
gm installer SHA256: `undefined`

## Peer artifacts

| name | status | ok | blocking | hash | next action |
|---|---|---|---|---|---|
| gmweb-release-readiness | PASS | true | false | 0473e2502a8d | None; rolloutAction READY |
| oscraft-release | UNAVAILABLE | null | false | none | None |
| bitvoice-release | UNAVAILABLE | null | false | none | Generate Bitvoice release artifact when ready |
| bitvoice-service-contract | UNAVAILABLE | null | false | none | Use as fallback contract until release artifact exists |
| bitvoice-lock | UNAVAILABLE | null | false | none | Generate lock when peer release is finalized |
| wscheppity-extraction | UNAVAILABLE | null | false | none | None |
| wscheppity-vendor-ready | PENDING | null | false | none | 247420 vendors wscheppity only after READY.json ok=true; no gmweb action |
| extra-extraction | UNAVAILABLE | null | false | none | None |
| extra-status | UNAVAILABLE | null | false | none | Generate status when extraction finalizes |
| bota-coordination | UNAVAILABLE | null | false | none | None |
| hy3d-content | UNAVAILABLE | null | false | none | None |
| hy3d-delivery | UNAVAILABLE | null | false | none | None |

PENDING: wscheppity-vendor-ready
UNAVAILABLE: oscraft-release, bitvoice-release, bitvoice-service-contract, bitvoice-lock, wscheppity-extraction, extra-extraction, extra-status, bota-coordination, hy3d-content, hy3d-delivery
BLOCKING: none

Command: `npm run check:workspace-release -- --watch --once`; validator: `npm run validate:workspace-release`.
This packet reads peer artifacts only. Missing optional artifacts are informational; present red artifacts block.
