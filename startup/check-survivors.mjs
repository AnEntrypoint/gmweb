#!/usr/bin/env node
import { spawnSync } from 'child_process';

function psFields(pid, field) {
  return (spawnSync('ps', ['-o', `${field}=`, '-p', pid], { encoding: 'utf8' }).stdout || '').trim();
}

function liveServiceChain() {
  const listener = (spawnSync('sh', ['-c', "ss -tlnp 2>/dev/null | grep ':9897 ' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2"], { encoding: 'utf8' }).stdout || '').trim();
  const chain = new Set();
  for (let pid = listener; pid && pid !== '0' && pid !== '1' && chain.size < 16; pid = psFields(pid, 'ppid')) chain.add(pid);
  return chain;
}

const ps = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
const own = String(process.pid);
const parent = String(process.ppid);
const live = liveServiceChain();
const survivors = (ps.stdout || '').split('\n').filter((line) => {
  const trimmed = line.trimStart();
  const pid = trimmed.split(/\s+/)[0];
  if (!trimmed || pid === own || pid === parent || live.has(pid)) return false;
  if (/check-release-readiness|check-hidden-tokens|check-survivors/.test(line)) return false;
  return /github:AnEntrypoint\/agentgui#main|GM_INSTALL_DRY_RUN=1|gmweb-simulated-startup-|gmweb-container-path-|live-post-restart-probe\.mjs/.test(line);
});
if (survivors.length) {
  console.error(survivors.join('\n'));
  process.exit(1);
}
console.log('no survivor processes');
