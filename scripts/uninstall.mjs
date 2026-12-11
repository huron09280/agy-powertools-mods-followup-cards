import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { PLUGIN_ID, modPaths } from '../lib/paths.mjs';

function atomicWriteJson(filePath, value) {
  const dir = dirname(filePath);
  const tmp = join(dir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

export function uninstallCompanionMod({ home, purgeData = false } = {}) {
  const paths = modPaths(home);
  let removedPluginDir = false;
  let removedConfigEntry = false;
  let removedDataDir = false;

  if (existsSync(paths.installedDir)) {
    rmSync(paths.installedDir, { recursive: true, force: true });
    removedPluginDir = true;
  }

  if (existsSync(paths.configFile)) {
    try {
      const parsed = JSON.parse(readFileSync(paths.configFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.plugins && PLUGIN_ID in parsed.plugins) {
        delete parsed.plugins[PLUGIN_ID];
        atomicWriteJson(paths.configFile, parsed);
        removedConfigEntry = true;
      }
    } catch {}
  }

  if (purgeData && existsSync(paths.dataDir)) {
    rmSync(paths.dataDir, { recursive: true, force: true });
    removedDataDir = true;
  }

  return {
    pluginId: PLUGIN_ID,
    removedPluginDir,
    removedConfigEntry,
    removedDataDir
  };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const purgeData = process.argv.includes('--purge-data');
  const res = uninstallCompanionMod({ purgeData });
  console.log(`Uninstalled ${res.pluginId}`);
  console.log(`  Removed plugin dir:   ${res.removedPluginDir}`);
  console.log(`  Removed config entry: ${res.removedConfigEntry}`);
  console.log(`  Purged plugin data:   ${res.removedDataDir}`);
}
