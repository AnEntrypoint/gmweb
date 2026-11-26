# Pending validation

The gmweb window for the /gm/ terminal work and the installer contract. Tree validated by `npm run check` (exit 0: 63, 37, 65, 28, 22, 9, 76, 16 and 19/19 simulated-startup checks).

Pushed in this window: b27fcfe (terminal pins, nginx terminal socket location, compose defaults, checks) and the installer-contract fix (release-manifest contract, shared lib/gm-installer.mjs, anchored manifest version, smoke-test safety for agentgui, rollout report regenerated).

Held, owner decision: live nginx reload and agentgui restart onto 0662339. Nothing reloads from this push: the live host picks up the template only on the next container restart (rest-of-startup fetches STARTUP_REF=main), or through an in-place copy plus `nginx -s reload`, which has not been run.

Live check still red until the reload: `node startup/check-agentgui-terminal.mjs --live` (terminal WebSocket 401 from nginx Basic).
