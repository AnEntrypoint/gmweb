import { readFileSync, readdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = process.argv.includes('--live');
const TERMINALS = 'http://localhost/gm/api/terminal/sessions';
const SOCKET = TERMINALS + '/0123456789abcdef';
const PASSED = [];
const FAILED = [];

function read(path) { return readFileSync(join(ROOT, path), 'utf8'); }

function expect(name, ok, detail = '') {
  if (ok) PASSED.push(name);
  else FAILED.push(detail ? name + ': ' + detail : name);
}

function walk(dir) {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(m?js|cjs|sh|json|ya?ml)$/.test(entry.name) ? [path] : [];
  });
}

function blocks(source, header) {
  const lines = source.split('\n');
  return lines.flatMap((line, i) => {
    if (line.trim() !== header) return [];
    const end = lines.findIndex((l, j) => j > i && /^  \}$/.test(l));
    return [lines.slice(i, end + 1).join('\n')];
  });
}

const UPGRADE_HEADERS = [
  'proxy_set_header Upgrade $http_upgrade;',
  'proxy_set_header Connection "upgrade";',
  'proxy_http_version 1.1;',
];
const WS_HEADER = 'location ~ "^/gm/api/terminal/sessions/[0-9a-f]{16}$" {';
const GM_HEADER = 'location /gm/ {';
const SYNC_HEADER = 'location = /gm/sync {';

function checkNginx(label, source) {
  const servers = source.split('\n').filter((l) => /^server \{$/.test(l)).length;
  const ws = blocks(source, WS_HEADER);
  expect(label + ': terminal websocket location in every server block', ws.length === servers, ws.length + ' of ' + servers);
  ws.forEach((block, i) => {
    expect(label + ': terminal websocket ' + i + ' skips nginx basic auth', block.includes('auth_basic off;'));
    expect(label + ': terminal websocket ' + i + ' proxies to agentgui without a URI', block.includes('proxy_pass http://127.0.0.1:9897;'));
    UPGRADE_HEADERS.forEach((h) => expect(label + ': terminal websocket ' + i + ' carries ' + h, block.includes(h)));
  });
  const gm = blocks(source, GM_HEADER);
  expect(label + ': /gm/ location in every server block', gm.length === servers, gm.length + ' of ' + servers);
  gm.forEach((block, i) => {
    expect(label + ': /gm/ ' + i + ' keeps basic auth', !block.includes('auth_basic off;'));
    expect(label + ': /gm/ ' + i + ' proxies the /gm/ prefix', block.includes('proxy_pass http://127.0.0.1:9897/gm/;'));
    UPGRADE_HEADERS.forEach((h) => expect(label + ': /gm/ ' + i + ' carries ' + h, block.includes(h)));
  });
  const sync = blocks(source, SYNC_HEADER);
  expect(label + ': /gm/sync location in every server block', sync.length === servers, sync.length + ' of ' + servers);
  sync.forEach((block, i) => expect(label + ': /gm/sync ' + i + ' skips basic auth', block.includes('auth_basic off;')));
}

const agentgui = read('startup/services/agentgui.js');
expect('agentgui pins the GitHub main spec', agentgui.includes("const AGENTGUI_PACKAGE = 'github:AnEntrypoint/agentgui#main';"));
expect('agentgui launches only through npx with that spec', agentgui.includes("spawnAgentGui(npxBin, ['-y', AGENTGUI_PACKAGE]"));
expect('agentgui child env inherits the supervisor env (PASSWORD)', agentgui.includes('env: { ...env, PATH: augmentedPath'));
expect('agentgui child env forces ENABLE_TERMINAL on', agentgui.includes("ENABLE_TERMINAL: '1'"));
expect('agentgui child env serves BASE_URL /gm', agentgui.includes("BASE_URL: '/gm'"));
expect('agentgui warns when PASSWORD is unset', agentgui.includes('if (!env.PASSWORD)'));
expect('supervisor hands its process env to services', read('startup/lib/supervisor.js').includes('const env = { ...process.env };'));

checkNginx('nginx template', read('docker/nginx-sites-enabled-default'));
checkNginx('nginx fallback', read('docker/nginx-setup.sh'));

const roots = readdirSync(ROOT).filter((n) => /^(Dockerfile|docker-compose)/.test(n));
const scanned = [...walk('startup'), ...walk('docker'), ...roots];
const zeroed = scanned.filter((f) => /ENABLE_TERMINAL\s*[:=]\s*['"]?0\b/.test(read(f)));
expect('compose files default PASSWORD and ENABLE_TERMINAL', ['docker-compose.yaml', 'docker-compose.headless.yaml'].every((f) => read(f).includes('- PASSWORD=${PASSWORD:-password}') && read(f).includes('- ENABLE_TERMINAL=${ENABLE_TERMINAL:-1}')));
expect('no shipped file sets ENABLE_TERMINAL to 0', zeroed.length === 0, zeroed.join(', '));

expect('AGENTS.md records terminal enablement and the socket route', read('AGENTS.md').includes('ENABLE_TERMINAL') && read('AGENTS.md').includes('/gm/api/terminal/sessions'));
expect('CLAUDE.md records terminal enablement and the socket route', read('CLAUDE.md').includes('ENABLE_TERMINAL') && read('CLAUDE.md').includes('/gm/api/terminal/sessions'));
expect('npm check runs this check', JSON.parse(read('package.json')).scripts.check.includes('startup/check-agentgui-terminal.mjs'));

if (LIVE) {
  const pw = process.env.PASSWORD || '';
  expect('live: PASSWORD is present in the environment', pw.length > 0);
  if (pw) {
    const quoted = pw.replace(/[\\"]/g, '\\$&');
    const probe = (url, { auth = false, ws = false } = {}) => {
      const lines = ['url = "' + url + '"', 'silent', 'max-time = 4', 'dump-header = "-"', 'output = "/dev/null"'];
      if (auth) lines.push('user = "abc:' + quoted + '"');
      if (ws) lines.push('header = "Connection: Upgrade"', 'header = "Upgrade: websocket"', 'header = "Sec-WebSocket-Version: 13"', 'header = "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="');
      const result = spawnSync('curl', ['-K', '-'], { input: lines.join('\n') + '\n', encoding: 'utf8' });
      const responses = (result.stdout || '').split(/\r?\n\r?\n/).filter(Boolean);
      const last = responses[responses.length - 1] || '';
      const status = Number((last.match(/^HTTP\/\S+ (\d{3})/m) || [])[1] || 0);
      return { status, realm: /^www-authenticate:/im.test(last) };
    };
    const unauth = probe(TERMINALS);
    const authed = probe(TERMINALS, { auth: true });
    const wsUnauth = probe(SOCKET, { ws: true });
    const wsToken = probe(SOCKET + '?token=' + encodeURIComponent(pw), { ws: true });
    expect('live: unauthenticated terminal list is refused by nginx basic auth', unauth.status === 401 && unauth.realm, 'status ' + unauth.status);
    expect('live: authenticated terminal list answers 200 (terminal build, not 404)', authed.status === 200, 'status ' + authed.status);
    expect('live: terminal websocket without token is refused by agentgui, not nginx', wsUnauth.status === 401 && !wsUnauth.realm, 'status ' + wsUnauth.status + ' realm ' + wsUnauth.realm);
    expect('live: terminal websocket with token upgrades', wsToken.status === 101, 'status ' + wsToken.status);
  }
}

for (const name of PASSED) console.log('PASS ' + name);
for (const name of FAILED) console.log('FAIL ' + name);
console.log(FAILED.length ? 'agentgui terminal check: ' + FAILED.length + ' failing, ' + PASSED.length + ' passing' : 'agentgui terminal check: ' + PASSED.length + ' passing');
process.exit(FAILED.length ? 1 : 0);
