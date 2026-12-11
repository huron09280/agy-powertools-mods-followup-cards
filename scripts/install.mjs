import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { PLUGIN_ID, modPaths } from '../lib/paths.mjs';

const DIST_FILES = [
  'LICENSE',
  'README.md',
  'README_EN.md',
  'package.json',
  'plugin.json',
  'install.sh',
  'install.ps1',
  'uninstall.sh',
  'uninstall.ps1',
  'lib/paths.mjs',
  'lib/config-store.mjs',
  'lib/ai-client.mjs',
  'lib/cards-generator.mjs',
  'lib/cdp-host.mjs',
  'lib/client-ui.js',
  'lib/sidecar-web-ui.mjs',
  'sidecars/followup-cards/sidecar.json',
  'sidecars/followup-cards/main.mjs',
  'scripts/install.mjs',
  'scripts/uninstall.mjs'
];

function atomicWriteJson(filePath, value) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function installCompanionMod({
  sourceDir = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  home
} = {}) {
  const paths = modPaths(home);
  const srcRoot = resolve(sourceDir);
  const destRoot = resolve(paths.installedDir);

  if (srcRoot === destRoot) {
    throw new Error('Source directory and install directory are identical');
  }

  const pkg = JSON.parse(readFileSync(join(srcRoot, 'plugin.json'), 'utf8'));
  if (pkg.name !== PLUGIN_ID) {
    throw new Error(`Unexpected plugin name: ${pkg.name}`);
  }

  mkdirSync(paths.pluginsDir, { recursive: true });
  const stageDir = join(paths.pluginsDir, `.stage-${PLUGIN_ID}-${process.pid}-${randomBytes(4).toString('hex')}`);
  const backupDir = join(paths.pluginsDir, `.backup-${PLUGIN_ID}-${process.pid}-${randomBytes(4).toString('hex')}`);
  let backedUp = false;

  try {
    mkdirSync(stageDir, { recursive: true });
    for (const rel of DIST_FILES) {
      const from = join(srcRoot, rel);
      if (!existsSync(from)) throw new Error(`Missing required package file: ${rel}`);
      const to = join(stageDir, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { dereference: true });
    }

    if (existsSync(destRoot)) {
      renameSync(destRoot, backupDir);
      backedUp = true;
    }
    renameSync(stageDir, destRoot);
    if (backedUp) {
      rmSync(backupDir, { recursive: true, force: true });
    }
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    if (backedUp && !existsSync(destRoot) && existsSync(backupDir)) {
      try { renameSync(backupDir, destRoot); } catch {}
    }
    throw err;
  }

  // Register plugin in ~/.gemini/config/config.json without disturbing other plugins
  let config = {};
  if (existsSync(paths.configFile)) {
    try {
      const parsed = JSON.parse(readFileSync(paths.configFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
    } catch {}
  }
  config.plugins = (config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins))
    ? { ...config.plugins }
    : {};
  config.plugins[PLUGIN_ID] = {
    ...(config.plugins[PLUGIN_ID] && typeof config.plugins[PLUGIN_ID] === 'object' ? config.plugins[PLUGIN_ID] : {}),
    enabled: true
  };
  atomicWriteJson(paths.configFile, config);

  return {
    pluginId: PLUGIN_ID,
    version: pkg.version,
    installedDir: destRoot,
    configFile: paths.configFile,
    dataDir: paths.dataDir,
    fileCount: DIST_FILES.length
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const result = installCompanionMod();
  console.log(`Installed ${result.pluginId} v${result.version} (${result.fileCount} files)`);
  console.log(`  Plugin dir: ${result.installedDir}`);
  console.log(`  Config:     ${result.configFile}`);
  console.log(`  Data dir:   ${result.dataDir}`);
  console.log('Restart Antigravity (Cmd+Q / Quit and reopen) to activate the Follow-up Cards sidecar.');
}
