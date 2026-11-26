#!/usr/bin/env node
import { createHash } from 'crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import { basename, dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { spawnSync } from 'child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = process.argv.includes('--live');
const RELEASE_PATH = join(ROOT, 'startup/lib/gm-release.mjs');
const SERVICE_PATH = join(ROOT, 'startup/services/gm-install.js');
const checks = [];
const failures = [];

function ok(name, condition, detail = '') {
  checks.push({ name, passed: Boolean(condition), detail });
  if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}

async function expectRejection(promise, pattern) {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return pattern.test(error.message) ? 'refused' : error.message;
  }
}

function startServer(manifest, archive, file) {
  const server = createServer((req, res) => {
    if (req.url === '/manifest.json') return res.end(JSON.stringify(manifest));
    if (req.url === `/${file}`) return res.end(archive);
    res.statusCode = 404;
    res.end();
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done({
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((closed) => server.close(closed)),
  })));
}

async function fixtureContract(release, scratch) {
  const target = release.targetFor();
  const pkg = `gmnew-${target}`;
  const buildDir = join(scratch, 'build', pkg);
  mkdirSync(buildDir, { recursive: true });
  writeFileSync(join(buildDir, 'gm'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$GM_FIXTURE_LOG"\n', { mode: 0o755 });
  writeFileSync(join(buildDir, 'gm-core'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const archivePath = join(scratch, `gmnew-1.2.3-${target}.tar.gz`);
  spawnSync('tar', ['-czf', archivePath, '-C', join(scratch, 'build'), pkg]);
  const archive = readFileSync(archivePath);
  const file = basename(archivePath);
  const asset = { file, sha256: createHash('sha256').update(archive).digest('hex'), size: archive.length, version: '9.9.9' };
  const manifest = { version: '1.2.3', assets: { [target]: asset } };
  const log = join(scratch, 'invocations.log');
  const env = { ...process.env, GM_FIXTURE_LOG: log };

  const good = await startServer(manifest, archive, file);
  const goodRoot = join(scratch, 'home-good', '.gmnew');
  const mcpConfig = join(scratch, 'mcp.json');
  let result = null;
  try {
    result = await release.installRelease({ root: goodRoot, releaseBase: good.base, target, mcpConfig, env });
    ok('install resolves the top-level manifest version', result.version === '1.2.3', String(result.version));
    ok('installed gm binary is executable', (statSync(join(goodRoot, 'current', 'gm')).mode & 0o111) !== 0);
    ok('current links to the versioned install', lstatSync(join(goodRoot, 'current')).isSymbolicLink() && readlinkSync(join(goodRoot, 'current')) === join('versions', '1.2.3'));
    ok('update state records the manifest version', JSON.parse(readFileSync(join(goodRoot, 'current', '.gmnew-update.json'), 'utf8')).version === '1.2.3');
    ok('native gm install ran with the MCP config', readFileSync(log, 'utf8').includes(`install --mcp-config ${mcpConfig}`));
    const before = readFileSync(log, 'utf8');
    await release.installRelease({ root: join(scratch, 'home-skip', '.gmnew'), releaseBase: good.base, target, mcpConfig, skipRegister: true, env });
    ok('skip-register leaves the native install untouched', readFileSync(log, 'utf8') === before);
    await release.installRelease({ root: goodRoot, releaseBase: good.base, target, env });
    ok('reinstalling the same version succeeds', existsSync(join(goodRoot, 'current', 'gm')));
  } finally {
    await good.close();
  }

  const badSha = await startServer({ ...manifest, assets: { [target]: { ...asset, sha256: '0'.repeat(64) } } }, archive, file);
  try {
    const shaRoot = join(scratch, 'home-badsha', '.gmnew');
    ok('sha256 mismatch refuses the install', await expectRejection(release.installRelease({ root: shaRoot, releaseBase: badSha.base, target, env }), /sha256 mismatch/) === 'refused');
    ok('sha256 mismatch installs nothing', !existsSync(join(shaRoot, 'current')) && !existsSync(join(shaRoot, 'versions')));
  } finally {
    await badSha.close();
  }

  const badSize = await startServer({ ...manifest, assets: { [target]: { ...asset, size: asset.size + 1 } } }, archive, file);
  try {
    ok('size mismatch refuses the install', await expectRejection(release.installRelease({ root: join(scratch, 'home-badsize', '.gmnew'), releaseBase: badSize.base, target, env }), /size mismatch/) === 'refused');
  } finally {
    await badSize.close();
  }
}

async function liveContract(release) {
  const manifest = await release.fetchManifest(release.RELEASE_BASE);
  const problems = release.manifestProblems(manifest);
  ok('live manifest has the linux targets with file, sha256 and size', problems.length === 0, problems.join(' | '));
  const target = release.targetFor();
  const asset = manifest.assets?.[target];
  if (!asset) {
    ok(`live manifest has the ${target} asset`, false);
    return;
  }
  const response = await fetch(`${release.RELEASE_BASE}/${asset.file}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  let verified = 'verified';
  try { release.verifyAsset(bytes, asset); } catch (error) { verified = error.message; }
  ok(`live ${target} archive matches the manifest sha256 and size`, verified === 'verified', verified);
  const scratch = mkdtempSync(join(process.env.HYPERAGENT_SCRATCH || '/config/tmp', 'gmweb-live-'));
  try {
    const archivePath = join(scratch, asset.file);
    writeFileSync(archivePath, bytes);
    const listing = spawnSync('tar', ['-tzf', archivePath], { encoding: 'utf8' }).stdout || '';
    ok('live archive contains gm and gm-core under the installer package directory',
      listing.includes(`gmnew-${target}/gm\n`) && listing.includes(`gmnew-${target}/gm-core\n`));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

ok('release-manifest module exists', existsSync(RELEASE_PATH), RELEASE_PATH);
ok('no vendored install script remains', !existsSync(join(ROOT, 'docker/install-gm.sh')));
const service = readFileSync(SERVICE_PATH, 'utf8');
ok('gm-install runs no shell installer', !/install-gm\.sh|resolveInstallerCommand|\bspawn\(/.test(service));
ok('gm-install uses the release module', service.includes("from '../lib/gm-release.mjs'") && service.includes('installRelease('));

let release = null;
if (existsSync(RELEASE_PATH)) {
  release = await import(pathToFileURL(RELEASE_PATH).href);
  ok('release module exports the install contract', ['installRelease', 'targetFor', 'fetchManifest', 'manifestProblems', 'verifyAsset', 'RELEASE_BASE'].every((name) => name in release));
}
if (release && release.installRelease) {
  const scratch = mkdtempSync(join(process.env.HYPERAGENT_SCRATCH || '/config/tmp', 'gmweb-gm-release-'));
  try {
    await fixtureContract(release, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (LIVE) await liveContract(release);
}

for (const c of checks) console.log(`${c.passed ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? ` -- ${c.detail}` : ''}`);
console.log(`\n${checks.length - failures.length}/${checks.length} gm-release checks passed`);
if (failures.length) {
  console.error(`\n${failures.length} failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
