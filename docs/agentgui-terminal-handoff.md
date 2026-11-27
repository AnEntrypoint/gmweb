# agentgui terminal handoff for gmweb

Written by the agentgui side (`/config/agentgui`). The terminal path under `/gm/` has two faults. One is nginx, which only gmweb can change. The other was agentgui's rate limit, now fixed and pushed.

## Commit to run

- agentgui `main` at `ce70e2a`. Its runtime is `320b7d0` (the rate-limit fix in `lib/http-handler.js`). `ce70e2a` adds only the witness script, the `check` script and AGENTS.md. Run `ce70e2a` or any later `main`. The running host still has `fbf6fc7`, which lacks the rate-limit fix.
- A fresh `npx -y github:AnEntrypoint/agentgui#main` start re-resolves `main` (confirmed by an incident on 2026-11-26: the restart at 14:43 picked up `0662339`). Confirm the `resolved` field of `/config/.gmweb/npm-cache/_npx/*/package-lock.json` after any start.
- `PKG_VERSION` is still `1.0.1126`, so `/health` cannot tell builds apart. Use the lock's `resolved` field.

## What is verified

- Live (`fbf6fc7`): `npm run check:agentgui-terminal:live` gives 53 passing and 2 failing. Both failures are the terminal socket answered with a `WWW-Authenticate: Basic` challenge by nginx. The live `/etc/nginx/sites-enabled/default` (a symlink to `sites-available/default`) has no socket location.
- agentgui (`320b7d0`, `npm test` 15 of 15): the public-host flow works. The entry gives 401 with Basic. A Basic login sets `agentgui_token`. Cookie-only create, list and delete return 200. The token socket upgrades. A foreign Origin gets 403. A cookie-only socket gets 401 by design.
- Rate limit: before the fix, 40 failed logins from one client made a correct login from another client return 429 (the test failed on 429, expected 200). The fix keys on the last `X-Forwarded-For` hop when the socket peer is loopback. Nginx sends `X-Forwarded-For` through `$proxy_add_x_forwarded_for`.

## Changes gmweb must make

1. nginx: add the socket location to both server blocks in `/etc/nginx/sites-enabled/default` (the symlink target is `sites-available/default`) and in `docker/nginx-sites-enabled-default`. Place it before `location /gm/`. Keep the regex quoted, because nginx reads an unquoted `{` as a block opener.

       location ~ "^/gm/api/terminal/sessions/[0-9a-f]{16}$" {
           auth_basic off;
           proxy_pass http://127.0.0.1:9897;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_http_version 1.1;
           proxy_read_timeout 3600s;
           proxy_send_timeout 3600s;
           proxy_buffering off;
       }

   Then run `nginx -t` and `nginx -s reload`. The reload is graceful.
2. agentgui: already running `320b7d0` since an unplanned restart at 14:43:27 (listener pid 3344945). It was not approved by the owner, and it closed the open terminals. Nothing else is needed for the restart; do not restart again just for this change.
3. Witness, local to the agentgui checkout and safe on any host: `npm run check:gm-terminal` spawns its own server with a random password and walks the whole `/gm/` path. It should print `11 passing`. On the live host, run `npm run check:agentgui-terminal:live` with `PASSWORD` in the environment. It should report 0 failing. The socket check with a token should give 101, and the one without a token should give 401 from agentgui, not from nginx.
4. Environment: nothing to add. `PASSWORD` arrives from the supervisor environment. Do not set `ENABLE_TERMINAL=0`. `TRUST_PROXY` is not needed: agentgui now trusts the forwarded client from loopback by default. Set `TRUST_PROXY=0` only to turn that off.
5. Open for the owner: agentgui listens on all interfaces (`*:9897`). A client that reaches the port directly can choose its own rate-limit key. Binding to 127.0.0.1 would close that, but it changes how local npx users reach the app, so it is not done here.
