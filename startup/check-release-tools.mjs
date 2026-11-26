#!/usr/bin/env node
import { existsSync, readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = [
  'startup/check-release-readiness.mjs',
  'startup/validate-release-readiness.mjs',
  'startup/check-workspace-release.mjs',
  'startup/validate-workspace-release.mjs',
];
const RETIRED = [
  ['/workspace/gm checkout', /\/workspace\/gm\b/],
  ['GM_SOURCE override', /GM_SOURCE/],
  ['vendored installer copy', /docker\/install-gm\.sh/],
  ['upstream install.sh', /gm\/scripts\/install\.sh/],
  ['retired drift gate', /check-gm-upstream-drift|watch-gm-drift/],
];
const ARTIFACTS = ['docs/RELEASE_READINESS.json', 'docs/RELEASE_READINESS.md', 'docs/WORKSPACE_RELEASE.json', 'docs/WORKSPACE_RELEASE.md'];
const checks = [];
const failures = [];

function ok(name, condition, detail = '') {
  checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

for (const tool of TOOLS) {
  ok(`${tool} exists and parses`, existsSync(join(ROOT, tool)) && spawnSync(process.execPath, ['--check', join(ROOT, tool)]).status === 0);
  const text = read(tool);
  for (const [label, pattern] of RETIRED) ok(`${tool} has no ${label}`, !pattern.test(text), (text.match(pattern) || [''])[0]);
  ok(`${tool} reads the release module`, text.includes('startup/lib/gm-release.mjs'));
}
for (const tool of TOOLS.slice(0, 2)) ok(`${tool} runs the release-contract gate`, read(tool).includes('scripts/check-gm-release-contract.mjs'));
for (const artifact of ARTIFACTS) {
  const text = existsSync(join(ROOT, artifact)) ? read(artifact) : '';
  ok(`${artifact} carries no retired installer path`, text.length > 0 && !/\/workspace\/gm\b|docker\/install-gm\.sh/.test(text));
}

for (const c of checks) console.log(`${c.passed ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` -- ${c.detail}` : ''}`);
console.log(`\n${checks.length - failures.length}/${checks.length} release-tools checks passed`);
if (failures.length) {
  console.error(`\n${failures.length} failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
