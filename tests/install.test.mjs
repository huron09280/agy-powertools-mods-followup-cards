import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installCompanionMod } from '../scripts/install.mjs';
import { uninstallCompanionMod } from '../scripts/uninstall.mjs';

test('plugin.json conforms strictly to Agy Powertools companion mod naming and size rules', () => {
  const file = resolve('plugin.json');
  const st = statSync(file);
  assert.ok(st.size > 0 && st.size <= 32 * 1024);
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  assert.match(manifest.name, /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/);
  assert.ok(manifest.displayName && manifest.version && manifest.author && manifest.description);
});

test('install.ps1 is compatible with Windows PowerShell 5.1 (no PS7 ternary operator)', () => {
  const ps1 = readFileSync(resolve('install.ps1'), 'utf8');
  assert.equal(/\?\s*\$env:/.test(ps1), false, 'must not use PowerShell 7 ternary operator');
  assert.match(ps1, /agy-node\.cmd/);
  assert.match(ps1, /agy-node\.exe/);
});

test('installCompanionMod and uninstallCompanionMod preserve agy-powertools and other plugins', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'ptmod-home-'));
  try {
    const ptDir = join(fakeHome, '.gemini', 'config', 'plugins', 'agy-powertools');
    mkdirSync(ptDir, { recursive: true });
    writeFileSync(join(ptDir, 'marker.txt'), 'untouched');

    const cfgFile = join(fakeHome, '.gemini', 'config', 'config.json');
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
    writeFileSync(cfgFile, JSON.stringify({
      plugins: { 'agy-powertools': { enabled: true } },
      userSettings: { theme: 'light' }
    }, null, 2));

    const res = installCompanionMod({ home: fakeHome });
    assert.equal(res.pluginId, 'agy-powertools-mods-followup-cards');
    assert.equal(existsSync(join(res.installedDir, 'plugin.json')), true);
    assert.equal(existsSync(join(res.installedDir, 'sidecars', 'followup-cards', 'sidecar.json')), true);

    const cfgAfterInstall = JSON.parse(readFileSync(cfgFile, 'utf8'));
    assert.deepEqual(cfgAfterInstall.plugins['agy-powertools'], { enabled: true });
    assert.deepEqual(cfgAfterInstall.plugins['agy-powertools-mods-followup-cards'], { enabled: true });
    assert.deepEqual(cfgAfterInstall.userSettings, { theme: 'light' });
    assert.equal(readFileSync(join(ptDir, 'marker.txt'), 'utf8'), 'untouched');

    // Simulate private plugin data
    mkdirSync(res.dataDir, { recursive: true });
    writeFileSync(join(res.dataDir, 'config.json'), '{}');

    const unRes = uninstallCompanionMod({ home: fakeHome, purgeData: true });
    assert.equal(unRes.removedPluginDir, true);
    assert.equal(unRes.removedConfigEntry, true);
    assert.equal(unRes.removedDataDir, true);
    assert.equal(existsSync(res.installedDir), false);
    assert.equal(existsSync(res.dataDir), false);

    const cfgAfterUninstall = JSON.parse(readFileSync(cfgFile, 'utf8'));
    assert.deepEqual(cfgAfterUninstall.plugins['agy-powertools'], { enabled: true });
    assert.equal('agy-powertools-mods-followup-cards' in cfgAfterUninstall.plugins, false);
    assert.equal(readFileSync(join(ptDir, 'marker.txt'), 'utf8'), 'untouched');
  } finally {
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
