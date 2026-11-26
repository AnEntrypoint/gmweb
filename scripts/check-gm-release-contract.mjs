#!/usr/bin/env node
import { readFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { spawnSync } from 'child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = process.argv.includes('--live');
const INSTALLER = join(ROOT, 'docker/install-gm.sh');
const SERVICE = join(ROOT, 'startup/services/gm-install.js');
const CONTRACT = await import(pathToFileURL(join(ROOT, 'startup/lib/gm-installer.mjs')).href);
const { MANIFEST_URL, RELEASE_BASE, installerVersion, manifestProblems, missingInstallerContract } = CONTRACT;
const checks = [];
const failures = [];

function ok(name, condition, detail = '') {
  checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}

function curl(url, args = []) {
  return spawnSync('curl', ['-fsSL', '--retry', '2', '--max-time', '60', ...args, url], { encoding: 'buffer' });
}

const installer = readFileSync(INSTALLER, 'utf8');
const service = readFileSync(SERVICE, 'utf8');
ok('vendored installer exists', existsSync(INSTALLER), INSTALLER);
ok('installer carries the release-manifest contract', missingInstallerContract(installer).length === 0, missingInstallerContract(installer).join(' | '));
ok('installer default release base matches the contract', installer.includes(RELEASE_BASE));
ok('installer reads the manifest version from its start only', installer.includes('sed -n \'s/^{"version":"'));
ok('gm-install uses the shared contract module', service.includes("from '../lib/gm-installer.mjs'") && service.includes('MANIFEST_URL'));
ok('gm-install has no upstream install.sh fetch', !/raw\.githubusercontent\.com\/[^'"\s]*install\.sh/.test(service));
ok('active code has no /workspace checkout dependency', !/\/workspace\/gm/.test(installer + service + readFileSync(join(ROOT, 'startup/lib/gm-installer.mjs'), 'utf8')));
ok('manifest URL is the release manifest', MANIFEST_URL === `${RELEASE_BASE}/manifest.json`);
ok('container rollout copies the installer into the fetched tree', readFileSync(join(ROOT, 'docker/rest-of-startup.sh'), 'utf8').includes('cp /tmp/gmweb/docker/install-gm.sh /opt/gmweb-startup/install-gm.sh'));

if (LIVE) {
  const fetched = curl(MANIFEST_URL);
  ok('live release manifest is fetchable', fetched.status === 0, `curl exit ${fetched.status}`);
  if (fetched.status === 0) {
    const text = fetched.stdout.toString('utf8');
    let manifest = null;
    try { manifest = JSON.parse(text); } catch (error) { ok('live release manifest parses as JSON', false, error.message); }
    if (manifest) {
      const problems = manifestProblems(manifest);
      ok('live manifest has the linux targets with file, sha256 and size', problems.length === 0, problems.join(' | '));
      ok('installer version extraction matches the manifest version', installerVersion(text) === manifest.version, `${installerVersion(text)} vs ${manifest.version}`);
      const asset = manifest.assets?.['x64-linux'];
      if (asset) {
        const scratch = mkdtempSync(join(ROOT, '.gm-release-check-'));
        try {
          const archive = join(scratch, asset.file);
          const download = spawnSync('curl', ['-fsSL', '--retry', '2', '--max-time', '120', '-o', archive, `${RELEASE_BASE}/${asset.file}`], { encoding: 'utf8' });
          ok('live x64-linux archive is downloadable', download.status === 0, `curl exit ${download.status}`);
          if (download.status === 0) {
            const bytes = readFileSync(archive);
            ok('archive sha256 matches the manifest', createHash('sha256').update(bytes).digest('hex') === asset.sha256);
            ok('archive size matches the manifest', statSync(archive).size === asset.size, `${statSync(archive).size} vs ${asset.size}`);
            const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' }).stdout || '';
            const pkg = 'gmnew-x64-linux';
            ok('archive contains gm and gm-core under the installer package directory', listing.includes(`${pkg}/gm\n`) && listing.includes(`${pkg}/gm-core\n`));
          }
        } finally {
          rmSync(scratch, { recursive: true, force: true });
        }
      }
    }
  }
}

for (const c of checks) console.log(`${c.passed ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` -- ${c.detail}` : ''}`);
console.log(`\n${checks.length - failures.length}/${checks.length} gm-release checks passed`);
if (failures.length) {
  console.error(`\n${failures.length} failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
