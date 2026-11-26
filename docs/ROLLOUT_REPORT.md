# gmweb rollout report

Generated: 2026-11-26T14:45:28.926Z
ok: true

## State

- gmweb HEAD: `b27fcfe75be9e4a79194f91b3df2bad3a7e0a10d` (dirty worktree)
- gmweb vendored installer SHA256: `b965f69740e4c92a6c22370fbe905e0deaec223f56ecceb68cf1b1e3ad248af8`
- installer contract release-manifest; missing markers: `0`
- active AgentGUI spec: `github:AnEntrypoint/agentgui#main`
- offline post-restart: OFFLINE_PLAN_VALID
- live post-restart: UNAVAILABLE
- live probe SELFTEST: 4/4
- explicit probe: `npm run probe:post-restart -- --url <base> --log <path>`
- simulated startup: PASS (19/19)
- simulation command: `npm run simulate:startup`
- release readiness: `npm run check:release-readiness` -> `docs/RELEASE_READINESS.json`

## Gate counts

- static-source: 63/63, exit=0, status=PASS
- runtime-install: 37/37, exit=0, status=PASS
- container-startup-path: 65/65, exit=0, status=PASS
- rollout-docs: 28/28, exit=0, status=PASS
- post-restart-offline: 22/22, exit=0, status=OFFLINE_PLAN_VALID
- post-restart-live: 22/22, exit=0, status=UNAVAILABLE
- gm-release-contract: 9/9, exit=0, status=PASS
- live-probe-selftest: 4/4, exit=0, status=SELFTEST
- live-probe-fixtures: 16/16, exit=0, status=PASS
- simulated-startup: 19/19, exit=0, status=PASS
- simulated-startup-gate: 13/13, exit=0, status=PASS

## Rollout

- Production: `docker compose restart gmweb`
- Headless: `docker compose -f docker-compose.headless.yaml restart gmweb-headless`
- Rollback: Revert changed files on main (or deployment STARTUP_REF), then repeat the same container restart.
- Drift action (manual only): `undefined`

This report is offline and non-destructive. See `docs/POST-RESTART.md` and `docs/CONTAINER-ROLLOUT.md`.
