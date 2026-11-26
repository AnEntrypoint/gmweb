import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { installRelease, RELEASE_BASE } from '../lib/gm-release.mjs';

const NAME = 'gm-install';
const HOME_DIR = '/config';
const GMNEW_ROOT = join(HOME_DIR, '.gmnew');
const LOG_DIR = join(HOME_DIR, 'logs');
const LOG_FILE = join(LOG_DIR, 'gm-install.log');
const GM_EXE = join(GMNEW_ROOT, 'current', 'gm');
const STATE_FILE = join(GMNEW_ROOT, 'current', '.gmnew-update.json');
const RETRY_SECONDS = Math.max(30, Number(process.env.GMWEB_GM_INSTALL_RETRY_SECONDS || 300));

let installing = false;
let lastAttempt = 0;

function log(message) {
  const line = `[${NAME}] [${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(LOG_FILE, `${line}\n`, { flag: 'a' });
  } catch (error) {
    console.warn(`[${NAME}] Could not write install log: ${error.message}`);
  }
}

function isHealthy() {
  return existsSync(GM_EXE) && existsSync(STATE_FILE);
}

export function installOptions(env = process.env) {
  return {
    root: GMNEW_ROOT,
    releaseBase: env.GMNEW_RELEASE_BASE || RELEASE_BASE,
    mcpConfig: env.GMWEB_GM_MCP_CONFIG || '',
    skipRegister: env.GMNEW_SKIP_REGISTER === '1',
    env: { ...env, HOME: HOME_DIR },
  };
}

export const GM_INSTALL_RUNTIME = {
  NAME,
  LOG_FILE,
  GM_EXE,
  STATE_FILE,
  RETRY_SECONDS,
};

function startInstaller(env) {
  if (installing) return;
  if (env.GM_INSTALL_DRY_RUN === '1') {
    log('Dry run: resolved release install without downloading or installing');
    return;
  }
  installing = true;
  lastAttempt = Date.now();
  installRelease(installOptions(env))
    .then(({ version }) => log(`Installed gm ${version} from the release manifest and ran native gm install; health=${isHealthy()}`))
    .catch((error) => log(`Release install failed: ${error.message}`))
    .finally(() => { installing = false; });
  log('Started release install (non-blocking)');
}

export default {
  name: NAME,
  type: 'install',
  requiresDesktop: false,
  dependencies: [],

  async start(env) {
    log(`AUTO GM INSTALL source=${RELEASE_BASE}/manifest.json target=${GM_EXE} update=${env.GMNEW_AUTO_UPDATE || 'default'}`);
    if (env.GM_INSTALL_DRY_RUN === '1') startInstaller(env);
    else if (!isHealthy()) startInstaller(env);
    else log('Existing gm installation is healthy; native auto-update remains active');
    return { pid: 0, process: null, cleanup: async () => {} };
  },

  async health() {
    if (isHealthy()) return true;
    if (!installing && Date.now() - lastAttempt >= RETRY_SECONDS * 1000) {
      log(`Health check: gm missing; retry window ${RETRY_SECONDS}s elapsed`);
      startInstaller(process.env);
    } else {
      log(`Health check: gm not ready; installer=${installing ? 'running' : `waiting ${RETRY_SECONDS}s`}`);
    }
    return false;
  },
};
