import { createHash } from 'crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { spawn } from 'child_process';

export const RELEASE_BASE = 'https://github.com/AnEntrypoint/gm/releases/download/latest';
export const TARGETS = ['x64-linux', 'arm64-linux'];
const PACKAGE_FILE = /^gmnew-[A-Za-z0-9._-]+-(x64|arm64)-linux\.tar\.gz$/;
const VERSION = /^[A-Za-z0-9._-]+$/;

export function targetFor(platform = process.platform, arch = process.arch) {
  const cpu = { x64: 'x64', arm64: 'arm64' }[arch];
  if (platform !== 'linux' || !cpu) throw new Error(`unsupported platform ${platform}/${arch}`);
  return `${cpu}-linux`;
}

export function manifestProblems(manifest) {
  const problems = [];
  if (!VERSION.test(manifest.version || '')) problems.push('top-level version');
  for (const target of TARGETS) {
    const asset = manifest.assets?.[target];
    if (!asset) {
      problems.push(`${target} asset missing`);
      continue;
    }
    if (!PACKAGE_FILE.test(asset.file || '') || !asset.file.endsWith(`-${target}.tar.gz`)) problems.push(`${target} file name`);
    if (!/^[0-9a-f]{64}$/.test(asset.sha256 || '')) problems.push(`${target} sha256`);
    if (!Number.isInteger(asset.size) || asset.size <= 0) problems.push(`${target} size`);
  }
  return problems;
}

export function verifyAsset(bytes, asset) {
  if (bytes.length !== asset.size) throw new Error(`size mismatch for ${asset.file}: expected ${asset.size}, got ${bytes.length}`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== asset.sha256) throw new Error(`sha256 mismatch for ${asset.file}: expected ${asset.sha256}, got ${sha256}`);
}

async function getBytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`cannot fetch ${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function fetchManifest(releaseBase = RELEASE_BASE) {
  return JSON.parse((await getBytes(`${releaseBase}/manifest.json`)).toString('utf8'));
}

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`${command} ${args.join(' ')} exited ${code}: ${output.trim().slice(-400)}`));
    });
  });
}

function previousVersion(current) {
  const stat = existsSync(current) ? lstatSync(current) : null;
  if (!stat) return '';
  if (stat.isSymbolicLink()) return basename(readlinkSync(current));
  try {
    return JSON.parse(readFileSync(join(current, '.gmnew-update.json'), 'utf8')).version || `legacy-${Date.now()}`;
  } catch {
    return `legacy-${Date.now()}`;
  }
}

function switchVersion(root, packageDir, version) {
  const versions = join(root, 'versions');
  const current = join(root, 'current');
  mkdirSync(versions, { recursive: true });
  const previous = previousVersion(current);
  if (previous && lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) renameSync(current, join(versions, previous));
  const target = join(versions, version);
  if (existsSync(target)) renameSync(target, `${target}.retired-${Date.now()}`);
  renameSync(packageDir, target);
  if (previous && previous !== version) {
    const link = join(root, `previous-${previous}`);
    rmSync(link, { force: true });
    symlinkSync(join('versions', previous), link);
  }
  const next = join(root, 'current.next');
  rmSync(next, { force: true });
  symlinkSync(join('versions', version), next);
  renameSync(next, current);
}

export async function installRelease({
  root,
  releaseBase = RELEASE_BASE,
  target = targetFor(),
  mcpConfig = '',
  skipRegister = false,
  env = process.env,
}) {
  const manifest = await fetchManifest(releaseBase);
  const problems = manifestProblems(manifest).filter((problem) => problem.startsWith(target) || problem === 'top-level version');
  if (problems.length) throw new Error(`manifest is not usable for ${target}: ${problems.join(', ')}`);
  const asset = manifest.assets[target];
  const bytes = await getBytes(`${releaseBase}/${asset.file}`);
  verifyAsset(bytes, asset);

  mkdirSync(root, { recursive: true });
  const stage = mkdtempSync(join(root, 'stage.'));
  try {
    const archive = join(stage, asset.file);
    writeFileSync(archive, bytes);
    await run('tar', ['-xzf', archive, '-C', stage], env);
    const packageDir = join(stage, `gmnew-${target}`);
    for (const name of ['gm', 'gm-core']) {
      if (!existsSync(join(packageDir, name))) throw new Error(`archive ${asset.file} does not contain gmnew-${target}/${name}`);
      chmodSync(join(packageDir, name), 0o755);
    }
    writeFileSync(join(packageDir, '.gmnew-update.json'), `${JSON.stringify({ checked_ms: Date.now(), etag: '', version: manifest.version })}\n`);
    switchVersion(root, packageDir, manifest.version);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }

  const gm = join(root, 'current', 'gm');
  if (!skipRegister) {
    const args = ['install', ...(mcpConfig ? ['--mcp-config', mcpConfig] : [])];
    await run(gm, args, env);
  }
  return { version: manifest.version, gm };
}
