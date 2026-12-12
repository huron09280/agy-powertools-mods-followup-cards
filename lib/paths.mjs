import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-followup-cards';

export function antigravityUserDataDir({
  platform = process.platform,
  env = process.env,
  home = homedir()
} = {}) {
  if (env.ANTIGRAVITY_USER_DATA_DIR) return env.ANTIGRAVITY_USER_DATA_DIR;
  const p = platform === 'win32' ? win32 : posix;
  if (platform === 'win32') {
    return p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'Antigravity');
  }
  if (platform === 'darwin') {
    return p.join(home, 'Library', 'Application Support', 'Antigravity');
  }
  return p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'Antigravity');
}

export function devToolsPortFile(options = {}) {
  const env = options.env || process.env;
  if (options.portFile) return options.portFile;
  if (env.ANTIGRAVITY_CDP_PORT_FILE) return env.ANTIGRAVITY_CDP_PORT_FILE;
  if (env.AGY_BROWSER_ACTIVE_PORT_FILE) return env.AGY_BROWSER_ACTIVE_PORT_FILE;
  const p = (options.platform || process.platform) === 'win32' ? win32 : posix;
  return p.join(antigravityUserDataDir(options), 'DevToolsActivePort');
}

export function modPaths(home = homedir()) {
  const resolvedHome = resolve(home);
  const geminiRoot = join(resolvedHome, '.gemini');
  return {
    home: resolvedHome,
    geminiRoot,
    configFile: join(geminiRoot, 'config', 'config.json'),
    pluginsDir: join(geminiRoot, 'config', 'plugins'),
    installedDir: join(geminiRoot, 'config', 'plugins', PLUGIN_ID),
    dataDir: join(geminiRoot, 'antigravity', 'plugin_data', PLUGIN_ID),
    configPath: join(geminiRoot, 'antigravity', 'plugin_data', PLUGIN_ID, 'config.json'),
    powertoolsProvidersPath: join(geminiRoot, 'antigravity', 'plugin_data', 'agy-powertools', 'ai-providers.json'),
    powertoolsSettingsPath: join(geminiRoot, 'antigravity', 'plugin_data', 'agy-powertools', 'settings.json')
  };
}
