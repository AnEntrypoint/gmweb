# gmweb release readiness

Generated: 2026-11-26T15:22:15.613Z
ok: true
rolloutAction: READY: docker compose restart gmweb (or headless variant) after change is accepted on STARTUP_REF=main
livePostRestart: UNAVAILABLE
gm contract: release-manifest
release module SHA256: 740c41758282fbee4c50fbcb505013ca49161c8b71cb76e8fcf16397c5e30b52
sourceFingerprint: d7ef802068ba5b004244973dd34db23d4e24757383942adc4812080df32e739d

## Commands

- root-check: `npm run check` exit=0 status=PASS counts=58/58,27/27,59/59,28/28,22/22,15/15,75/75,16/16,19/19,13/13
- startup-check: `npm --prefix startup run check` exit=0 status=PASS counts=58/58,27/27,59/59,28/28,22/22,15/15,75/75,16/16,19/19,13/13
- runtime-install: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-runtime-install.mjs` exit=0 status=PASS counts=27/27
- container-path: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-container-startup-path.mjs` exit=0 status=PASS counts=59/59
- rollout-docs: `/config/nvm/versions/node/v24.14.1/bin/node scripts/check-rollout-docs.mjs` exit=0 status=PASS counts=28/28
- post-restart-offline: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-post-restart.mjs --offline` exit=0 status=PASS counts=22/22
- post-restart-live: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-post-restart.mjs --live` exit=0 status=UNAVAILABLE counts=22/22
- gm-release-contract: `/config/nvm/versions/node/v24.14.1/bin/node scripts/check-gm-release-contract.mjs` exit=0 status=PASS counts=15/15
- probe-selftest: `npm run probe:post-restart` exit=0 status=PASS counts=4/4
- probe-fixtures: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-live-probe-fixtures.mjs` exit=0 status=PASS counts=16/16
- simulate-startup: `npm run simulate:startup` exit=0 status=PASS counts=19/19
- simulation-gate: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-simulated-startup.mjs` exit=0 status=PASS counts=19/19,13/13
- report-rollout: `npm run report:rollout` exit=0 status=PASS counts=none
- validate-rollout-report: `npm run validate:rollout-report` exit=0 status=PASS counts=75/75
- node-check-js: `/config/nvm/versions/node/v24.14.1/bin/node --check startup/check-release-readiness.mjs` exit=0 status=PASS counts=none
- bash-n-start: `bash -n startup/start.sh` exit=0 status=PASS counts=none
- bash-n-root-startup: `bash -n startup.sh` exit=0 status=PASS counts=none
- node-check-release-module: `/config/nvm/versions/node/v24.14.1/bin/node --check startup/lib/gm-release.mjs` exit=0 status=PASS counts=none
- git-diff-check: `git diff --check` exit=0 status=PASS counts=none
- hidden-token-scan: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-hidden-tokens.mjs` exit=0 status=PASS counts=none
- active-forbidden-grep: `grep -RInE agentgui@1\.0\.1126|agentgui@latest|bunx.*agentgui@|npx -y agentgui startup docker Dockerfile Dockerfile.headless --exclude=check-*.mjs --exclude=validate-*.mjs --exclude=rollout-report.mjs --exclude=live-post-restart-probe.mjs --exclude=gm-install.log` exit=1 status=PASS counts=none
- ps-survivor-scan: `/config/nvm/versions/node/v24.14.1/bin/node startup/check-survivors.mjs` exit=0 status=PASS counts=none

Decision: `ok: true` means every deterministic gate passed. `UNAVAILABLE` for the live post-restart probe is allowed and means no local deployment was reachable.
Artifacts: `docs/RELEASE_READINESS.json` and `docs/RELEASE_READINESS.md`. Validator: `npm run validate:release-readiness`.
