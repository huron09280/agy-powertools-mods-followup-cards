import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { modPaths } from '../../lib/paths.mjs';
import { createConfigStore, resolveEffectiveRuntimeConfig } from '../../lib/config-store.mjs';
import { createCardsGenerator } from '../../lib/cards-generator.mjs';
import { startCdpHost } from '../../lib/cdp-host.mjs';
import { startSidecarWebUi } from '../../lib/sidecar-web-ui.mjs';

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  const norm = p => {
    try { return realpathSync(p); } catch { return p; }
  };
  return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]);
})();

export async function startFollowupCardsSidecar({
  home,
  env = process.env,
  onLog = msg => console.log(`[followup-cards] ${msg}`)
} = {}) {
  const paths = modPaths(home);
  const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  const configStore = createConfigStore(paths.configPath);
  const { config: bootCfg } = resolveEffectiveRuntimeConfig(configStore.get(), {
    env,
    settingsPath: paths.powertoolsSettingsPath,
    providersPath: paths.powertoolsProvidersPath
  });
  onLog(`Loaded v${version} (enabled=${bootCfg.enabled}, model=${bootCfg.model || 'unset'}, synced=${bootCfg.syncedFromPowertools}, triggerMode=${bootCfg.triggerMode})`);
  const generator = createCardsGenerator({ maxCache: 64 });

  const cdpHost = startCdpHost({
    version,
    configStore,
    generator,
    powertoolsSettingsPath: paths.powertoolsSettingsPath,
    powertoolsProvidersPath: paths.powertoolsProvidersPath,
    env,
    onLog
  });

  const closeWebUi = await startSidecarWebUi({
    version,
    configStore,
    getCdpStatus: () => cdpHost.status(),
    onConfigChanged: async () => {
      generator.clear();
      await cdpHost.broadcastConfigUpdate();
    },
    powertoolsSettingsPath: paths.powertoolsSettingsPath,
    powertoolsProvidersPath: paths.powertoolsProvidersPath,
    env
  }).catch(() => async () => {});

  return {
    version,
    configStore,
    generator,
    cdpHost,
    async stop() {
      generator.clear();
      await cdpHost.stop();
      await closeWebUi();
    }
  };
}

if (isDirectRun) {
  const runtime = await startFollowupCardsSidecar();
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      if (stopping) return;
      stopping = true;
      try {
        await runtime.stop();
      } finally {
        process.exit(0);
      }
    });
  }
}
