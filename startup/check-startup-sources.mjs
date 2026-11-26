#!/usr/bin/env node
import { readFileSync, existsSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { RELEASE_BASE, missingInstallerContract } from './lib/gm-installer.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const checks = [];

function file(relative) {
  return readFileSync(join(ROOT, relative), 'utf8');
}

function ok(name, condition, detail = '') {
  checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function shellSyntax(relative, interpreter) {
  const result = spawnSync(interpreter, ['-n', join(ROOT, relative)], { encoding: 'utf8' });
  ok(`${interpreter} -n ${relative}`, result.status === 0, (result.stderr || result.stdout || '').trim());
}

function nodeSyntax(relative) {
  const result = spawnSync(process.execPath, ['--check', join(ROOT, relative)], { encoding: 'utf8' });
  ok(`node --check ${relative}`, result.status === 0, (result.stderr || result.stdout || '').trim());
}

const activeFiles = [
  'startup/services/agentgui.js',
  'startup/services/gm-install.js',
  'startup/index.js',
  'startup/config.json',
  'startup/start.sh',
  'startup.sh',
  'docker/rest-of-startup.sh',
  'docker/background-installs.sh',
  'docker/custom_startup.sh',
  'docker/install-gm.sh',
];
const activeCode = activeFiles.filter(f => /\.(js|mjs|sh)$/.test(f)).map(f => stripComments(file(f))).join('\n');
const agentgui = file('startup/services/agentgui.js');
const agentguiCode = stripComments(agentgui);
const gmInstall = file('startup/services/gm-install.js');
const gmInstallCode = stripComments(gmInstall);
const installer = file('docker/install-gm.sh');

const npmSpecPattern = /(?:AGENTGUI_PACKAGE|packageName\s*=)\s*['"`]agentgui(?:@[^'"`]*)?['"`]|spawn\([^)]*,\s*\[\s*(?:['"`]-y['"`]\s*,\s*)?['"`]agentgui(?:@[^'"`]*)?['"`]/;
ok('AgentGUI has no npm package spec in active startup code', !npmSpecPattern.test(activeCode), 'checked package assignments and spawn arguments');
const retiredPin = ['agentgui', '1.0.1126'].join('@');
ok('old pinned AgentGUI version is absent from active code', !activeCode.includes(retiredPin));
ok('AGENTGUI_PACKAGE is a GitHub source', /AGENTGUI_PACKAGE\s*=\s*['"]github:AnEntrypoint\/agentgui#main['"]/.test(agentguiCode));

const npxLines = activeCode.split('\n').filter(line => /npx/.test(line) && /agentgui|AGENTGUI_PACKAGE/i.test(line));
ok('AgentGUI npx invocation found', npxLines.length > 0);
const agentGuiSpawnPattern = /(?:spawn|spawnAgentGui)\(\s*npxBin\s*,\s*\[\s*['"]-y['"]\s*,\s*AGENTGUI_PACKAGE\s*\]/;
ok('AgentGUI npx uses -y and AGENTGUI_PACKAGE', agentGuiSpawnPattern.test(agentguiCode));
ok('AgentGUI spawn wrapper delegates to child_process spawn', /function spawnAgentGui\([^)]*\)[\s\S]*?return \(testSpawn \|\| spawn\)\(bin, args, options\)/.test(agentguiCode));
ok('All AgentGUI npx specs are github:', npxLines.every(line => !/['"]agentgui(?:@[^'"]*)?['"]/.test(line)));
ok('Docs state the github: rule', /any `npx` invocation for AgentGUI must use `github:` syntax/i.test(file('GM_INSTALL.md')));

ok('gm-install resolves the shared release contract', gmInstallCode.includes("from '../lib/gm-installer.mjs'") && gmInstallCode.includes('MANIFEST_URL'));
ok('installer default release base matches the release contract', installer.includes(RELEASE_BASE));
ok('installer contains the release-manifest contract', missingInstallerContract(installer).length === 0, missingInstallerContract(installer).join(' | '));
const installerTokens = [
  '$RELEASE_BASE/manifest.json',
  'sha256sum',
  'shasum -a 256',
  'EXPECTED_SHA',
  'ACTUAL_SHA',
  'EXPECTED_SIZE',
  'ACTUAL_SIZE',
  '$HOME/.gmnew',
  '$INSTALL_ROOT/current',
  '.gmnew-update.json',
  'GMNEW_SKIP_REGISTER',
  '"$EXE" install',
  '--mcp-config',
];
for (const token of installerTokens) ok(`installer contains ${token}`, installer.includes(token));
ok('gm-install writes/uses auto-update state', gmInstallCode.includes('GMNEW_AUTO_UPDATE') && gmInstallCode.includes('.gmnew-update.json'));
ok('gm-install does not use stale add-mcp registration', !/add-mcp/.test(gmInstallCode));
ok('installer does not use stale add-mcp registration', !/^[ \t]*(?!#).*add-mcp/m.test(installer));
ok('gm-install documents 15-minute auto-update', /15 minutes/.test(file('GM_INSTALL.md')) && /GMNEW_AUTO_UPDATE=0/.test(file('GM_INSTALL.md')));
ok('GM_INSTALL documents canonical --mcp-config command', file('GM_INSTALL.md').includes('gm install --mcp-config <path>'));


ok('gm-install start detaches installer', /detached:\s*true/.test(gmInstallCode));
ok('gm-install start does not await the installer', /async start\(env\)[\s\S]*?return \{ pid: 0/.test(gmInstallCode));
ok('health checks retry installation', /async health\(\)[\s\S]*?startInstaller\(/.test(gmInstallCode));
ok('service registered in supervisor', file('startup/index.js').includes("'gm-install'"));
ok('service enabled in config', JSON.parse(file('startup/config.json')).services['gm-install']?.enabled === true);
ok('blocking startup leaves slow work async', /nohup bash \/custom-cont-init\.d\/rest-of-startup\.sh/.test(file('docker/custom_startup.sh')));
ok('rest-of-startup starts supervisor without waiting on background installs', /Background installs continue async/.test(file('docker/rest-of-startup.sh')));

const secretTargets = [
  'startup/services/agentgui.js', 'startup/services/gm-install.js', 'startup/check-runtime-install.mjs', 'startup/index.js',
  'startup/config.json', 'docker/install-gm.sh', 'docker/rest-of-startup.sh',
  'GM_INSTALL.md', 'SETUP.md', 'readme.md', 'AGENTS.md', 'CLAUDE.md',
  'AGENTGUI_STATUS.md', 'AGENTGUI_FINAL_STATUS.md',
];
const secretPatterns = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
  /(?:token|api[_-]?key|secret)\s*[:=]\s*['"][^'"$<{]{12,}['"]/i,
];
for (const relative of secretTargets) {
  const text = file(relative);
  ok(`no secret literals in ${relative}`, !secretPatterns.some(pattern => pattern.test(text)));
}

for (const relative of [
  'startup/services/agentgui.js', 'startup/services/gm-install.js', 'startup/check-runtime-install.mjs', 'startup/index.js',
  'startup/lib/service-utils.js', 'startup/lib/service-templates.js',
]) nodeSyntax(relative);
for (const relative of ['startup/start.sh', 'startup.sh', 'docker/rest-of-startup.sh', 'docker/background-installs.sh', 'docker/custom_startup.sh']) shellSyntax(relative, 'bash');
shellSyntax('docker/install-gm.sh', 'sh');
const parseJson = spawnSync(process.execPath, ['-e', 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))', join(ROOT, 'startup/config.json')], { encoding: 'utf8' });
ok('startup/config.json parses', parseJson.status === 0, (parseJson.stderr || '').trim());

for (const check of checks) console.log(`${check.passed ? 'PASS' : 'FAIL'} ${check.name}${check.detail ? ` -- ${check.detail}` : ''}`);
console.log(`\n${checks.length - failures.length}/${checks.length} checks passed`);
if (failures.length) {
  console.error(`\n${failures.length} failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
