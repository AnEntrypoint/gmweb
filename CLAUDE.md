@AGENTS.md

## Publish Identity Guardrail — MANDATORY

Before ANY `git push`, `gh repo create`, `gh repo edit`, `npm publish`, or other publish/attribution-affecting action from this repo, run:

```bash
gh api user --jq .login
git config --get user.name
git config --get user.email
```

The `gh` login MUST be `lanmower` and git identity MUST be `lanmower <admin@coas.co.za>` (or the currently-approved identity). If the `gh` login is `imraanlockhat` or any other account, or git user.name/email don't match, **STOP and do not push/publish**. Surface the mismatch to the user instead of proceeding — never silently push under whatever identity happens to be active. This repo has had publications wrongly attributed to `imraanlockhat` before; this check exists specifically to prevent recurrence and must not be skipped or assumed passing.

# Architecture & Philosophy

This document captures the architectural decisions, design philosophy, and critical gotchas for gmweb. The system is designed around principles of immediate startup, runtime installation, fresh cloning on every boot, and explicit recovery mechanisms.

## Design Philosophy

### Runtime Installation Over Build Time

The original build took 4+ minutes and produced a 5.17GB image. By deferring all tool installations (NVM, Node, npm packages, ttyd, SQLite modules) to container startup, we now have:
- Build time: ~2 seconds
- Image size: 4.15GB
- Cache-friendly: Config changes don't trigger rebuilds
- Resilience: Failed installs don't break the container; services retry via health checks
- Fresh state: Every container boot gets latest versions from remote

This is a philosophical commitment: **avoid the trap of stale cached state**. The image should be minimal; the container should be intelligent.

### Force-Fresh Clone on Every Boot

The `/opt/gmweb-startup/` directory persists across container restarts on the host filesystem. Without explicitly deleting and re-cloning from git, old code remains active even after git changes are deployed. This creates a dangerous illusion of freshness.

**Every boot must:**
1. Delete all startup files, services, configs from `/opt/gmweb-startup/`
2. Re-clone from git (minimal depth for speed)
3. Run fresh `npm install`
4. Regenerate authentication credentials

The only file preserved is `custom_startup.sh` itself (baked into Docker image), since overwriting a running script causes undefined behavior.

This prevents the most insidious category of bugs: *where the system appears to work but is running stale code*. Better to fail loudly on a bad git clone than silently run yesterday's code.

### Supervisor Startup Sequencing

Many services have external dependencies (GitHub downloads, large npm installs, database creation). Early designs blocked supervisor startup on these installs, causing container orchestration timeouts before supervisor even started.

**Solution:** Supervisor starts immediately after git clone (~30s), then background processes handle non-blocking installs. If an install fails, supervisor is already running; services discover missing dependencies via health checks and retry.

This is a **hierarchical resilience** pattern: block on fast operations (git clone, local npm install), non-block on slow operations. Services fail gracefully when dependencies are missing; don't let one slow install starve the entire boot sequence.

### Graceful Startup Failure Handling

The `custom_startup.sh` script uses `set +e` (NOT `set -e`) to ensure it completes even if individual module installs fail:

**Why this matters:**
- `set -e` causes bash to exit on first error, preventing supervisor from ever starting
- If better-sqlite3, bcrypt, or Bun install fails, the container can't launch services
- Container orchestration timeouts before startup completes, leaving system broken

**Implementation:**
- Failed module installs (better-sqlite3, bcrypt, Bun) logged as warnings, not errors
- Startup script always reaches "Starting supervisor" 
- Supervisor handles retry logic via health checks for failed services
- Services gracefully degrade if dependencies missing (AionUI works without bcrypt, services restart automatically)

This ensures supervisor always starts, even if critical module installation fails. Services retry failed installs via health check loops rather than hard exit on first failure.

### Authentication as Architectural Layers

Single `PASSWORD` env var controls all system authentication, but implementation varies by layer:

**HTTP layer (nginx):** apr1-hashed password in `/etc/nginx/.htpasswd`. Protects all routes before any application runs.

**Process layer (supervisor):** PASSWORD environment variable passed to all child services. Each service can implement its own auth using this shared credential.

**Application layer (AionUI):** Password hashes stored in SQLite database. Credentials set at startup via bcrypt.

This layered approach means:
- Changing PASSWORD requires regenerating nginx htpasswd (supervisor does this after desktop ready)
- Each layer is independent; one doesn't depend on others being configured
- HTTP protection exists even if applications are broken
- Services inherit credentials via environment without needing file access

### Desktop as Separate Concern (Not Supervisor-Managed)

XFCE desktop environment (xfce4-session, xfwm4, xfce4-panel, xfdesktop) is started by LinuxServer's s6 service manager, not gmweb's supervisor.

This decoupling matters:
- Desktop startup is completely independent of supervisor health
- If supervisor crashes, desktop remains responsive (Selkies can still capture the display)
- Desktop issues (Oracle kernel close_range syscall failures) don't block web services
- No timeout coupling between desktop and supervisor

The alternative—managing desktop via supervisor—creates a single point of failure. Desktop hangs would block service startup. Instead, they're parallel concerns.

### Recovery Through Explicit Checkpoints

Rather than relying on transient retry loops, gmweb uses explicit checkpoints:

- **D-Bus socket:** Must exist before XFCE starts. Explicitly wait for it (up to 10 attempts).
- **X11 socket:** Indicates Xvfb is ready. Supervisor waits for it (60s timeout).
- **nginx listening:** Two-phase htpasswd generation: early generation for safety, re-generation after nginx confirms it's listening.
- **Port binding:** Health checks verify services actually bind to ports (webssh2 gets 3 retries with 500ms delays to account for ttyd startup lag).

Each checkpoint is a verifiable state, not just "wait a little longer."

## Technical Caveats

### Selkies Authentication - Enforce nginx HTTP Basic Auth on /desk

**CRITICAL:** `/desk` MUST be protected by nginx HTTP Basic Auth backed by the `PASSWORD` env var (`/etc/nginx/.htpasswd`). Do NOT set `auth_basic off;` on any `/desk` location.

**Why:** Selkies' built-in auth was found NOT to gate `/desk/` in deployment — the endpoint served the desktop to anyone with no challenge. Relying on Selkies left the desktop publicly exposed. The single `PASSWORD` credential must protect `/desk` like every other route.

**Fix:** Let the `/desk*` locations inherit the server-level `auth_basic "Login Required"; auth_basic_user_file /etc/nginx/.htpasswd;`. Browsers resend the cached Basic credentials on the `/desk/websocket` upgrade, so the video stream still connects. Selkies' own login (if any) layers on top.

### Selkies Transport: WebRTC Behind a Cone NAT, WebSockets as Fallback

Selkies runs exactly one media transport at a time. `SELKIES_MODE` picks the one the server starts with, and because clients read the server's mode (`/desk/api/status`, and the `409` responses from `/api/websockets` and `/api/webrtc/signaling`) they follow it — there is no client-side automatic fallback. `SELKIES_ENABLE_DUAL_MODE=true` lets a controller switch at runtime: `POST /desk/api/switch` with `{"mode":"webrtc"|"websockets"}`. The default is `SELKIES_MODE=webrtc`, with WebSockets one click away if a network cannot carry the media.

- **WebSockets** carries media over the same websocket the browser already upgrades on the proxied HTTPS port. It needs nothing beyond TCP 443 reaching the container, so it works from the internet on any network.
- **WebRTC** sends media as UDP straight to the client, bypassing the proxy. The client can only connect if a candidate it is offered is reachable. That is why the deployment publishes `59000/udp` and why `SELKIES_WEBRTC_PUBLIC_IP` must name the public address (autodetected at boot; see `svc-selkies/run`).

**The edge firewall forwards no UDP rule for 59000, and that is fine — full ICE is what makes it work.** From this host the SonicWALL maps UDP with the source port preserved and independently of destination (measured against four separate STUN servers: every one reported the same `169.1.28.36:<source port>`). That is cone NAT, so inbound UDP is admitted by a mapping the host opens by sending first, and no forwarding rule is needed. **ICE-lite defeats this**: a lite agent answers connectivity checks but never sends its own, so it opens no mapping and the browser sits at "connecting" forever. `SELKIES_WEBRTC_ICE_LITE=false` is therefore the default — see the note in `svc-selkies/run`. A full agent also gathers a relay candidate, so TURN still works if configured.

**The advertised candidate is what usually breaks first, and it is our bug.** Selkies' UDP mux binds the container's own address (`10.0.2.2` on the Coolify bridge) and, with `SELKIES_WEBRTC_PUBLIC_IP` empty, names exactly that in the offer:

```
a=candidate:… 1 udp 2130706431 10.0.2.2 59000 typ host
```

No client can route to it, so ICE never completes no matter what the firewall allows. `SELKIES_WEBRTC_PUBLIC_IP` maps the private address through NAT1TO1 onto that mux candidate (verified: with it set, the same offer line reads `169.1.28.36 59000`). `svc-selkies/run` autodetects it at boot, so this needs no operator action.

**Watch out: s6 runs the service from `/run/service/svc-selkies/run`,** a copy of `/etc/s6-overlay/s6-rc.d/svc-selkies/run` taken at boot. Editing the `/etc` copy in a *live* container changes nothing until the container restarts, which is exactly how the public-IP fix first appeared not to work. Edit `/run/service/…` to affect a running service; the `/etc` copy is the one that matters at boot and is what this repo ships.

**What is checkable locally is the software half, and it has been checked.** Pair with the signalling socket as a client (`HELLO client {"client_type":"controller","client_slot":-1}`, then `SESSION server`) on `/desk/api/ws` and read the offer. A correct full-ICE server offer carries a host *and* a server-reflexive candidate on the public address, and no `a=ice-lite`:

```
a=candidate:… 1 udp 2130706431 169.1.28.36 59000 typ host
a=candidate:… 1 udp 1694498815 169.1.28.36 59000 typ srflx raddr 169.1.28.36 rport 59000
```

The selkies log line `WebRTC UDP mux: … share UDP port 59000 on <ip>` prints the *mux* address (`10.0.2.2`, the bridge IP) and will look wrong; `SELKIES_WEBRTC_PUBLIC_IP` rewrites it to the public address in the offer, which is where to look instead. Note a full-ICE agent answers an unauthenticated check with a Binding **Error** (`0x0111`) where the old ICE-lite agent answered blindly, so a probe that used to return Binding Success now returns an error — that is expected, not a regression.

**A real client over WebRTC has been verified end to end** — the whole handshake and media pipeline, not just the offer. The recipe is a headless Chromium driving the real page, which is worth reusing:

```bash
# inside the container; the playwright tree at /config/workspace/zellous/node_modules
PW=$PASSWORD NODE_PATH=/config/workspace/zellous/node_modules \
  /config/nvm/versions/node/v24.16.0/bin/node /tmp/wrtc_test.cjs
```

It launches `chromium` headless, opens `https://boxone.off.l-inc.co.za/desk/` with `httpCredentials`, then reads `window.__SELKIES_STREAMING_MODE__` and the `<video>` element. A healthy run logs `[webrtc] Connection complete`, `Received incoming video stream from peer` and `Received incoming audio stream from peer`, and after clicking the `Play Stream` affordance the element reports `paused:false`, `readyState:4` with `currentTime` advancing. Expect `paused:true` until that click — Selkies needs a user gesture, so do not read it as a failure. A screenshot of the run shows the live XFCE desktop, which is the clearest single proof the pipeline works.

**What that still does not cover is the NAT crossing** — the client in the recipe lives inside this host, so ICE completes over the LAN/docker path. A host-to-own-public-IP check cannot stand in: hairpinning confounds it and this one times out (TCP 443 hairpins and answers; UDP does not). The GitHub-runner datagram test also does not apply — it measured *unsolicited* inbound, which the cone NAT above never admits, which is exactly why `SELKIES_WEBRTC_ICE_LITE=false` matters. So for a genuinely external client, watch the server's own checks leave `59000` while capturing `udp port 59000` on this host, or just have someone load `/desk/` from a phone on cellular.

If the media path still cannot be carried, in order of preference:

- **A SonicWALL NAT + access rule forwarding UDP 59000** to `192.168.168.94`/`.118` — makes the first packet arrive without waiting for the server's checks. Optional, given cone NAT.
- **A TURN relay**, which needs no firewall change: both sides reach a public relay outbound. Selkies has Cloudflare TURN built in — set `SELKIES_ENABLE_CLOUDFLARE_TURN=true`, `SELKIES_CLOUDFLARE_TURN_TOKEN_ID` and `SELKIES_CLOUDFLARE_TURN_API_TOKEN` (from a Cloudflare TURN key; the domain does not need to be on Cloudflare). It is tried *before* `rtc.json` in Selkies' resolver, so the file does not shadow it. Media then relays through Cloudflare rather than the client directly.
- **ICE-TCP** (`SELKIES_WEBRTC_TCP_MUX_PORT`) advertises a passive TCP candidate for a client that cannot send UDP. It needs an inbound TCP port, and this host has none free (only 80 and 443 reach it, and Traefik terminates TLS on both), so it still means a firewall rule — a TCP one.

Switch transport at any time with:

```bash
curl -u abc:"$PASSWORD" -X POST https://boxone.off.l-inc.co.za/desk/api/switch \
  -H 'Content-Type: application/json' -d '{"mode":"websockets"}'
```

Check `/desk/api/status` for `current_mode`. This is also the fallback if WebRTC cannot connect on a given network — the desktop loads either way, since the page itself arrives over HTTPS.

### startup/start.sh: Node.js Binary Resolution

**Issue:** start.sh tried `which node` without sourcing NVM. Node installed via NVM at `/config/nvm/versions/node/vX.X.X/bin/node`. Default fallback `/usr/local/bin/node` doesn't exist.

**Fix:** Source NVM before running `which node`. Unset `NPM_CONFIG_PREFIX` (from LinuxServer base image) which conflicts with NVM.

### startup/services/webssh2.js: Health Check Shell Pipes

**Issue:** Health check `lsof -i :9999 | grep LISTEN` requires shell interpretation. `execSync()` without `shell: true` treats pipe as literal string, fails.

**Fix:** Add `shell: true` flag. Add 3 retry attempts with 500ms delays (ttyd needs time to bind port).

### nginx Regex Locations: Cannot Use proxy_pass With URI

**Error:** `"proxy_pass" cannot have URI part in location given by regular expression`

**Why:** nginx syntax restriction. Regex locations can't combine with path rewriting in proxy_pass.

**Workaround:** Use `rewrite` directive to strip the path, then bare `proxy_pass`:
```nginx
location ~ /desk/websockets? {
  rewrite ^/desk/(.*) /$1 break;
  proxy_pass http://127.0.0.1:8082;
}
```

### Supervisor Async Patterns: monitorHealth() Must Not Block

**Issue:** `monitorHealth()` is infinite loop. If awaited in supervisor startup, init hangs forever.

**Fix:** Run as fire-and-forget background task using `Promise.resolve(monitorHealth())`. Use `await new Promise(() => {})` to block startup properly without awaiting infinite loop.

### Docker Persistent Volume Process Persistence

**CRITICAL:** On persistent volumes (`/config` and `/opt`), processes from previous container boots keep running after container restart. This causes port conflicts and stale service instances.

**Symptom:** After redeploy, multiple supervisor instances run simultaneously. Services fail with `EADDRINUSE` errors. Health checks fail because old processes hold ports.

**Root cause:** Container restart doesn't kill processes. When the container restarts, PID namespace is preserved if using `--pid=host` or similar configurations.

**Fix:** Phase 0 of `custom_startup.sh` kills ALL old gmweb processes before starting new ones:
```bash
sudo pkill -f "node.*supervisor.js"
sudo pkill -f "node.*/opt/gmweb-startup"
sudo pkill -f "ttyd.*9999"
sudo fuser -k 9997/tcp 9998/tcp 9999/tcp 25808/tcp
sleep 2
```

**Why this matters:** Without this, every redeploy compounds the problem - old services never die, new ones can't start, system degrades until manual intervention.

### Docker Persistent Volume Log Caching

**Caveat:** Old logs in `/config/logs` persist across container restarts. Reading logs shows stale data from previous boot.

**Implication:** Cannot verify "did my code change actually execute?" without checking boot timestamp.

### HTTP Basic Auth Race Condition

**Issue:** custom_startup.sh generates htpasswd BEFORE nginx starts. Later, supervisor regenerates it, but if PASSWORD changed mid-boot, htpasswd becomes stale.

**Fix:** Two-phase generation:
1. custom_startup.sh generates early (for race condition safety, even though nginx reload fails silently)
2. supervisor.js regenerates AFTER confirming nginx is listening

### npm Cache Permissions on Persistent Volumes

**Issue:** When `/config` persists across container restarts, npm cache from previous boots becomes root-owned. When the `abc` user runs npm, permission errors occur:
```
npm error syscall mkdir
npm error path /config/.gmweb/npm-cache/_cacache/index-v5/...
npm error errno EACCES
```

**Root Cause:** Previous startup scripts set up npm cache in `/config/.gmweb/npm-cache` but didn't clean it between boots. On persistent volumes, stale root-owned files accumulate. `chown` and `chmod` alone can't fix filesystem corruption across restarts.

**Fix - Three-Layer Defense:**

1. **Early Cleanup (Phase 0.75):** BEFORE NVM is installed, completely delete `/config/.gmweb/{npm-cache,npm-global}` and recreate with 777 permissions.
2. **Post-NVM Cleanup:** IMMEDIATELY after npm becomes available, delete cache again and run `npm cache clean --force`.
3. **Pre-Supervisor Cleanup:** Right before installing supervisor, clean npm cache one final time.

All npm install commands happen AFTER cleanup layers.

**Why 777 Permissions:** Temporary measure during boot. npm needs to create subdirectories and cache files as `abc` user. This is safer than trying to fix permissions after npm runs and creates files with restrictive defaults.

### LinuxServer.io abc User UID/GID Detection

**Issue:** LinuxServer.io webtop image creates `abc` user with configurable UID via PUID environment variable. Container startup scripts hardcoded to UID 1000, but base image's abc user might have different UID (e.g., 911). When persistent `/config` volume contains files from previous container boot, permissions mismatch causes startup failures.

**Symptom:** Early startup errors like `mkdir: cannot create directory '/config': Permission denied` even though `/config` exists. Permission errors in XFCE launcher: `cp: target '/config/.config/xfce4/...': Permission denied`.

**Root Cause:** Persistent volume from previous boot has files owned by one UID, but new container's abc user has different UID. Hardcoded `chown $PUID:$PGID` with fallback to 1000 doesn't match actual user.

**Fix:** Dynamically detect actual abc user's UID/GID from system using `id` command:
```bash
ABC_UID=$(id -u abc 2>/dev/null || echo "")
ABC_GID=$(id -g abc 2>/dev/null || echo "")
PUID="${ABC_UID:-${PUID:-1000}}"
PGID="${ABC_GID:-${PGID:-1000}}"
```

This ensures chown operations use the actual running user's UID, not an assumed value.

### NVM Bin Directory Permissions

**Issue:** Supervisor runs as `abc` user. NVM bin directory owned by dockremap with 755 (not writable).

**Fix:** After NVM install, run `chmod 777 $NVM_DIR/versions/node/vX.X.X/bin`

### ttyd Installation: apt-get vs GitHub Static Binaries

**Issue:** GitHub ARM64 static binary (ttyd.aarch64) segfaults on some systems. Binary is statically linked and may be incompatible with specific kernels or libc versions.

**Symptom:** webssh2 service starts but immediately crashes. `ttyd --version` causes segmentation fault. Health checks continuously fail.

**Fix:** Use apt-get for ttyd on all architectures instead of GitHub releases. Apt version (1.7.4) is dynamically linked with proper dependencies and is architecture-tested.

**Why apt-get is better:**
- Dynamically linked binaries compatible with host system
- No external download failures or GitHub API issues
- Architecture-specific packages tested by distribution maintainers
- Consistent behavior across x86_64 and ARM64

**Code:** `sudo apt-get install -y ttyd`

### close_range Syscall Shim (Oracle Kernels)

**Issue:** Old Oracle kernels lack `close_range()` syscall. XFCE process spawning fails with "Operation not permitted".

**Symptom:** XFCE components (panel, desktop, window manager) don't launch.

**Fix:** Create C shim that stubs `close_range()` with errno=38. Inject via `LD_PRELOAD`. XFCE falls back to alternative methods when syscall fails.

### Supervisor Promise.all() Blocking on Long-Running Installs

**Issue:** Services grouped by dependency. Supervisor does `await Promise.all(startPromises)` for each group. If ANY service hangs (e.g., gcloud downloading 1GB SDK), entire supervisor blocks forever.

**Fix:** Disable services with hang potential (wrangler, gcloud, scrot, chromium-ext, playwriter). Keep only essential services enabled.

### XFCE Launcher as Background Process

**Why:** Custom XFCE component launcher runs AFTER supervisor (not blocking it). Supervisor starts immediately; desktop components launch in parallel.

**Alternative rejected:** Managing XFCE via supervisor would couple desktop health to service startup. If desktop hangs, supervisor blocks. Parallel approach is more resilient.

## Configuration Reference

**Paths:** All runtime files in `/opt/gmweb-startup/` (cloned from git every boot). Persistent files in `/config/`.

**Ports:** nginx 80/443, Selkies 8082, webssh2 9999, file-manager 9998.

**Environment:** PASSWORD (all auth), CUSTOM_PORT (external only, doesn't change internal routing).

**Services:** webssh2, file-manager, opencode, agentgui (enabled). wrangler, gcloud, scrot, chromium-ext, playwriter, glootie-oc, tmux (disabled).

**Logging:** `/config/logs/supervisor.log` (main log, rotated at 100MB). Per-service logs in `services/`. Archived logs named `*.archive-{timestamp}`.

## Service Architecture Details

**Supervisor:** Organizes services by dependency graph. Starts dependency groups sequentially; services within group start in parallel.

**Startup order:**
1. custom_startup.sh (D-Bus, nginx, permissions, Node.js)
2. s6-rc services (nginx, desktop environment, Selkies)
3. gmweb supervisor (web services)
4. Background installs (non-blocking: ttyd, npm packages)

**Health checks:** Run every 30s per service. Trigger restart on failure (up to 5 retries with exponential backoff).

**Service code location:** `/opt/gmweb-startup/services/*.js` (refreshed from git every boot).

## One-Time Setup: Moltbot

Moltbot (molt.bot workspace UI) disabled by default. To enable:
1. Set `"enabled": true` in `startup/config.json`
2. Optional: Set `MOLTBOT_PORT` env var (default 7890)
3. Optional: Update nginx location for different path
4. Restart container

Runs on port 7890, proxied to `/molt/`. See https://docs.molt.bot/ for configuration.

## PASSWORD Deployment Requirement

**CRITICAL:** The PASSWORD environment variable controls all system authentication. It MUST be set during container deployment.

**Default behavior:** If PASSWORD is not set, system defaults to literal string `"password"`.

**Deployment:**
```bash
docker-compose -e PASSWORD=MySecurePassword up -d

environment:
  - PASSWORD=MySecurePassword

docker run -e PASSWORD=MySecurePassword gmweb:latest
```

**⚠️ COMMON MISTAKE - Docker Syntax Error:**
```bash
docker run -e PASSWORD:MySecurePassword gmweb:latest

docker run -e PASSWORD=MySecurePassword gmweb:latest
```

**Why this matters:** Docker's `-e` flag requires `KEY=VALUE` syntax. Using `KEY:VALUE` will silently fail to set the environment variable, causing the system to use the default password "password" instead of your intended value. The startup logs will show `WARNING: PASSWORD not set in environment, using fallback 'password'` if this occurs.

**Password hash generation:** During startup, PASSWORD is hashed with `openssl passwd -apr1` and written to `/etc/nginx/.htpasswd`. This protects all HTTP routes with HTTP Basic Auth before any application layer runs.

**Verification:** After deployment with new PASSWORD:
```bash
curl -u abc:MySecurePassword https://your-domain.com/files/
```

Without proper PASSWORD deployment, users will fail to authenticate even if services are running correctly.

## AgentGUI Multi-Agent Interface

AgentGUI is a multi-agent UI that allows interacting with Claude Code and OpenCode agents. It's served on the `/gm/` endpoint (port 9897 internally, proxied via nginx on `/gm/`).

### Configuration

AgentGUI reads the `BASE_URL` environment variable to determine its routing prefix. The service is configured in `startup/services/agentgui.js`:

```javascript
const childEnv = {
  ...env,
  HOME: '/config',
  PORT: String(PORT),
  BASE_URL: '/gm',
  HOT_RELOAD: 'false',
  NODE_ENV: 'production'
};
```

**Important:** AgentGUI connects to itself (the server it's running on) via WebSocket and API calls. It is NOT an external service – it's self-contained. The `BASE_URL` variable tells the frontend JavaScript what prefix to use when making API calls.

### How It Works

1. **Frontend served from `/gm/`** – nginx proxies HTTP requests to agentgui server on port 9897
2. **Frontend makes API calls** – JavaScript uses `BASE_URL` variable injected at runtime: `window.__BASE_URL = '/gm'`
3. **WebSocket sync** – Frontend connects to `wss://localhost/gm/sync` for real-time updates
4. **ACP integration** – AgentGUI backend discovers and manages Claude Code / OpenCode ACP sessions

### Endpoint Summary

- **HTTP GET `/gm/`** – Serves the HTML interface (port 9897)
- **API `/gm/api/conversations`** – Get/create/list conversations
- **API `/gm/api/agents`** – Discover available agents (Claude Code, OpenCode)
- **WebSocket `/gm/sync`** – Real-time session sync and state recovery
- **API `/gm/api/sessions/*/stream-updates`** – Stream update events

### Disabled During Development

Previous versions had agentgui disabled because:
- Initial investigation thought it was hardcoded to external domain `buildesk.acc.l-inc.co.za`
- Actually, it was a misunderstanding – agentgui connects to itself via `BASE_URL` environment variable

**As of commit 71bf160:** AgentGUI is fully enabled and functional. It provides a multi-agent chat interface for interacting with Claude Code and OpenCode agents.

### Testing AgentGUI

```bash
ps aux | grep agentgui

curl -u abc:password http://localhost/gm/ | head -20

curl -u abc:password http://localhost/gm/api/agents

curl -u abc:password -X POST http://localhost/gm/api/conversations \
  -H "Content-Type: application/json" \
  -d '{"agentId":"claude-code","title":"Test"}' | head -5

```

### Terminal Access on /gm/

gmweb enables agentgui's terminals; nothing is set by hand on a host. `startup/services/agentgui.js` starts agentgui with the supervisor environment (so PASSWORD reaches it) plus `ENABLE_TERMINAL=1`. nginx serves the terminal REST routes under `/gm/api/terminal/` behind Basic auth, and the terminal WebSocket `/gm/api/terminal/sessions/<id>` without nginx Basic auth, because a browser WebSocket cannot send it; agentgui checks `?token=` against PASSWORD on that socket. The location is codified in both server blocks of `docker/nginx-sites-enabled-default` and in the `docker/nginx-setup.sh` fallback. Verify offline with `npm run check:agentgui-terminal` and on a running host with `npm run check:agentgui-terminal:live`, which needs PASSWORD in the environment and prints status codes only.

### Hot-Reload Disable Issue (Fixed)

**Problem:** AgentGUI frontend was injecting hot-reload WebSocket code even though `HOT_RELOAD=false` was set.

**Root Cause:** Environment variables set in bash command strings weren't being inherited by child processes (bunx/bun). The bash `-c` execution context doesn't properly propagate environment variables to spawned children.

**Fix:** Direct process spawn with an `env` object preserves `HOT_RELOAD`, `BASE_URL`, and `NODE_ENV`. The package pin shown in older history was retired on 2026-11-11: the active service now uses `spawn(npxBin, ['-y', 'github:AnEntrypoint/agentgui#main'], { env: childEnv })`. Any AgentGUI `npx` invocation must use `github:` syntax; see `GM_INSTALL.md`.

**Verification:** After restart, `/gm/` page no longer includes hot-reload WebSocket injection and page functionality is fully enabled.

## Opencode Plugin Installation

gmweb is installed as an opencode plugin during startup (Phase 1.7) to enable Claude Code agent capabilities. The plugin installation flow:

### How It Works

1. **Directory Setup:** Create `~/.config/opencode/plugin` with proper ownership (abc:abc)
2. **Repository Copy:** Copy gmweb from `/opt/gmweb-startup` to plugin directory using tar (excludes `node_modules`, `.git`, logs)
3. **Permission Fixing:** Ensure abc user can read/write all plugin files
4. **Dependency Install:** Run `bun install` in the plugin directory to install dependencies

### Technical Details

**Copy Method:** Uses tar to exclude stale/large directories:
```bash
(cd /opt/gmweb-startup && tar --exclude='node_modules' --exclude='.git' \
  --exclude='*.log' --exclude='.bun' -cf - .) | \
  (cd "$OPENCODE_PLUGIN_DIR" && tar -xf -)
```

**Why tar over cp/rsync:**
- More reliable with complex exclude patterns
- Preserves file attributes during copy
- Atomic operation (pipe creates output as destination receives input)
- Works consistently across all systems (no rsync dependency)

**Permission Flow:**
- Plugin directory created with 755 (rwxr-xr-x)
- Files set to 660 (rw-rw---- group-readable)
- Directories set to 750 (rwxr-x---)
- Ensures abc user can execute scripts and access files

**Bun Install Execution:**
- Runs as abc user (not root) to avoid permission issues
- Sets BUN_INSTALL and PATH environment variables
- 120-second timeout to prevent hanging
- Non-blocking: if Bun install fails, startup continues (plugin can be manually installed later)

### Manual Plugin Installation

If plugin installation fails during startup, manually install with:
```bash
cd ~/.config/opencode/plugin
bun install
```

### Troubleshooting

**Problem:** Plugin directory doesn't exist or is empty
- **Cause:** /opt/gmweb-startup not found or copy failed
- **Fix:** Verify git clone completed successfully and /opt/gmweb-startup contains startup files

**Problem:** "bun install failed" warning
- **Cause:** Bun not available or permission issues
- **Fix:** Manually run `cd ~/.config/opencode/plugin && bun install` after container boots

**Problem:** Plugin files have wrong permissions
- **Cause:** tar copy preserved restrictive permissions from source
- **Fix:** Run `chmod -R u+rwX,g+rX,o-rwx ~/.config/opencode/plugin`

## Complete Boot Sequence (Restructured - February 2026)

The gmweb boot architecture has been restructured to implement true non-blocking startup. **nginx and supervisor start first, then background tasks run async** - enabling fast service availability.

### New Boot Flow (Nginx-First Architecture)

```
Docker Container Starts
  ↓
PHASE 1: custom_startup.sh (BLOCKING - ~50-60 seconds)
  ├─ Phase 0.5: Permission setup
  ├─ Phase 0: nginx + htpasswd configuration and startup
  ├─ Phase 0-apt: System packages (unzip, jq, ttyd, gh, gcloud)
  ├─ Phase 0.75: npm cache clearing
  ├─ Phase 1: Git clone → /opt/gmweb-startup
  ├─ Phase 1.0a/b/c: beforestart/beforeend hooks, .bashrc, .profile
  ├─ Phase 2: nginx reload from git config
  ├─ Phase 1.1: NVM install and Node.js setup
  ├─ Phase 1.2: supervisor install and start 🚀
  └─ [nginx ready, supervisor running]

  ↓ [60-70 seconds total]
PHASE 2: s6-rc Services Start (automatically after Phase 1)
  ├─ Selkies video streaming server on port 8082
  ├─ Desktop environment (XFCE components)
  ├─ Web services (webssh2, file-manager, agentgui)
  └─ [/desk/ endpoint now responds to requests]

  ↓ [70+ seconds, parallel to services]
PHASE 3: background-installs.sh (NON-BLOCKING - spawned async with nohup)
  ├─ Phase 3.1: better-sqlite3, bcrypt installation
  ├─ Phase 3.2: agent-browser + Chromium download
  ├─ Phase 3.3: wrangler and global npm packages
  ├─ Phase 3.4: secondary npm package installs
  └─ Phase 3.5: comprehensive ownership enforcement (FINAL)

  ↓ [90-130 seconds total]
System Ready - All services healthy + all modules installed
  ├─ /desk/ working with video stream
  ├─ /files/, /ssh/, /gm/ all responding
  ├─ Full module suite available
  └─ User can access all features
```

### Architecture Rationale

**Why nginx-first?** The /desk/ endpoint is critical for user experience. By starting nginx first (Phase 0), it's available within 10 seconds, allowing Selkies video streaming to work immediately after supervisor starts.

**Why split blocking/non-blocking?** Module installations (better-sqlite3, bcrypt, agent-browser) are slow on ARM64 due to compilation and large downloads (Chromium). Moving them to background Phase 3 allows services to start and accept requests while installs continue.

**Why spawned separately?** `background-installs.sh` is spawned with `nohup`, making it completely independent. If it fails, the system remains fully functional. Services degrade gracefully with health checks that retry when modules become available.

### Boot Timeline

| Phase | Duration | Status | Services Available |
|-------|----------|--------|-------------------|
| Phase 0-1 | 0-50s | BLOCKING | nginx only |
| Phase 2 | 50-70s | supervisor spawns services | /desk/, /files/, /ssh/ |
| Phase 3 | 70-130s | background installs async | all endpoints (modules installing) |
| Complete | 130s | all ready | full feature set |

**Key Achievement:** /desk/ endpoint available at ~60-70s instead of 120-130s (50% faster).

### Critical Fixes Applied (All Committed & Pushed)

1. **Heredoc Delimiter Fix** (commit 11b80ed)
   - Removed leading whitespace from SQLITE_INSTALL_EOF, BCRYPT_INSTALL_EOF, NPM_INSTALL_EOF
   - Heredoc delimiters must start at column 0
   - Files: docker/custom_startup.sh lines 784, 796, 978

2. **Non-Blocking Module Installs** (commit 93eb59a)
   - better-sqlite3, bcrypt moved to background processes
   - Supervisor starts immediately (~30s) instead of waiting 60+s
   - Services use health checks to retry when modules available

3. **Startup Process Completion** (commit 7217899)
   - Changed from `set -e` to `set +e`
   - Script continues even if individual installs fail
   - Supervisor always reaches startup phase

4. **Log Function Reliability** (commit 16e2cb4)
   - Replaced pipes+tee with direct file append
   - Added explicit `sync` to prevent log loss
   - Startup logs always captured

5. **Plugin Name Mapping** (commit 21488f1)
   - opencode-config.js remaps "gloutie" → "gloutie-oc"
   - Handles legacy config from npm package
   - Ensures proper plugin loading

### Service Startup Order

**Group 1 (Sequential - Config setup):**
1. opencode-config - Merge configuration, fix plugin names
2. opencode - Install OpenCode CLI globally

**Group 2 (Sequential - Web infrastructure):**
1. webssh2 - Terminal service
2. file-manager - File browser
3. log-viewer - Log display

**Group 3 (Async - Web services):**
1. agentgui - GMGUI chat interface on /gm/
2. claude-config - Claude plugin sync
4. proxypilot - Proxy management
5. gloutie-oc - MCP tools and agents (async)

### Environment Variables

```bash
HOME=/config
GMWEB_DIR=/config/.gmweb
NVM_DIR=/config/nvm
npm_config_cache=/config/.gmweb/npm-cache
npm_config_prefix=/config/.gmweb/npm-global
LOG_DIR=/config/logs
OPENCODE_CONFIG_DIR=/config/.config/opencode
GLOOTIE_PLUGIN_DIR=/config/.config/opencode/gloutie-oc
XDG_RUNTIME_DIR=/run/user/0
XDG_CACHE_HOME=/config/.gmweb/cache
BUN_INSTALL=/config/.gmweb/cache/.bun
PASSWORD=<from deployment env var>
PUID=1000
PGID=1000
```

**PUID/PGID Usage:** The startup scripts use `PUID` and `PGID` environment variables to set ownership of all files in `/config`. This follows LinuxServer.io container standards. If not set, defaults to 1000:1000. To run with different UID/GID:

```bash
docker run -e PUID=1001 -e PGID=1001 -e PASSWORD=secret gmweb:latest
```

### Critical Paths

- `/opt/gmweb-startup/` - Fresh clone (every boot)
- `/config/.gmweb/` - Persistent state
- `/config/.config/opencode/opencode.json` - Generated config
- `/config/.config/opencode/gloutie-oc/` - Plugin directory
- `/config/logs/startup.log` - Boot diagnostics
- `/config/nvm/` - Node Version Manager

### Verification Checklist

- [x] Heredoc delimiters at column 0 (no indentation)
- [x] `set +e` prevents early exit
- [x] Module installs run in background with `&`
- [x] Log function uses direct append + sync
- [x] npm cache cleaned on boot
- [x] opencode-config service enabled in config.json
- [x] Plugin name mapping implemented
- [x] gloutie-oc installed from npm registry
- [x] All commits pushed to origin/main

### Next Boot Expected Behavior

1. Container starts
2. Supervisor launches within ~30 seconds
3. Services start and reach health checks within ~60s
4. System ready for user access
5. OpenCode session loads gloutie-oc plugin automatically

### Recovery Procedures

If supervisor doesn't start:
```bash
tail -200 /config/logs/startup.log
ls -la /opt/gmweb-startup/start.sh
which node
```

If services don't load:
```bash
tail -100 /config/logs/supervisor.log
tail -50 /config/logs/services/opencode-config.log
```

If gloutie-oc doesn't load:
```bash
ls -la ~/.config/opencode/gloutie-oc/
cat ~/.config/opencode/opencode.json
npm install gloutie-oc@latest -g
```
