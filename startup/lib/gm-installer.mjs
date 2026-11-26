export const RELEASE_BASE = 'https://github.com/AnEntrypoint/gm/releases/download/latest';
export const MANIFEST_URL = `${RELEASE_BASE}/manifest.json`;
export const TARGETS = ['x64-linux', 'arm64-linux'];

export const INSTALLER_CONTRACT = [
  'curl --retry 3 --retry-delay 1 --retry-all-errors -fsSL -o "$WORK/manifest.json" "$RELEASE_BASE/manifest.json"',
  'sed -n \'s/^{"version":"\\([^"]*\\)".*/\\1/p\'',
  'case "$(uname -s)" in',
  'case "$(uname -m)" in',
  'TARGET="$ARCH-$OS"',
  'PACKAGE="gmnew-$TARGET"',
  'EXPECTED_SHA="$2"',
  'EXPECTED_SIZE="$3"',
  '[ "$ACTUAL_SHA" = "$EXPECTED_SHA" ]',
  '[ "$ACTUAL_SIZE" = "$EXPECTED_SIZE" ]',
  'STAGE="$(mktemp -d "$INSTALL_ROOT/stage.XXXXXX")"',
  'swap_in "$STAGE/$PACKAGE" "$VERSION"',
  'ln -sfn "versions/$NEW_ID" "$INSTALL_ROOT/current.next"',
  'mv $MV_NOFOLLOW "$INSTALL_ROOT/current.next" "$CURRENT_DIR"',
  'STATE="$CURRENT_DIR/.gmnew-update.json"',
  'GMNEW_SKIP_REGISTER',
  '"$EXE" install --mcp-config "$MCP_CONFIG"',
  '"$EXE" install || die "gm install failed"',
];

export function missingInstallerContract(text) {
  return INSTALLER_CONTRACT.filter((marker) => !text.includes(marker));
}

export function installerVersion(manifestText) {
  return manifestText.replace(/[ \t\r\n]/g, '').match(/^\{"version":"([^"]*)"/)?.[1] ?? '';
}

export function manifestProblems(manifest) {
  const problems = [];
  if (!/^[A-Za-z0-9._-]+$/.test(manifest.version || '')) problems.push('top-level version');
  for (const target of TARGETS) {
    const asset = manifest.assets?.[target];
    if (!asset) {
      problems.push(`${target} asset missing`);
      continue;
    }
    if (!new RegExp(`^gmnew-[A-Za-z0-9._-]+-${target}\\.tar\\.gz$`).test(asset.file || '')) problems.push(`${target} file name`);
    if (!/^[0-9a-f]{64}$/.test(asset.sha256 || '')) problems.push(`${target} sha256`);
    if (!Number.isInteger(asset.size) || asset.size <= 0) problems.push(`${target} size`);
  }
  return problems;
}
