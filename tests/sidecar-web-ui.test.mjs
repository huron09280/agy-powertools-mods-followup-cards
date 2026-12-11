import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createConfigStore } from '../lib/config-store.mjs';
import { startSidecarWebUi } from '../lib/sidecar-web-ui.mjs';

test('sidecar web UI enforces token auth, hides raw API keys, and persists updates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-web-'));
  const store = createConfigStore(join(dir, 'config.json'));
  let changedCalls = 0;

  const close = await startSidecarWebUi({
    port: 0,
    token: 'secret-token-xyz',
    version: '1.0.0',
    configStore: store,
    getCdpStatus: () => ({ connected: true, attachedWindows: 1, lastError: '' }),
    onConfigChanged: () => { changedCalls++; },
    env: { __PTMOD_ALLOW_EPHEMERAL_PORT: '1' }
  });

  try {
    const unauth = await fetch(`${close.origin}/api/status`);
    assert.equal(unauth.status, 401);

    const statusRes = await fetch(`${close.origin}/api/status`, {
      headers: { 'x-sidecar-token': 'secret-token-xyz' }
    });
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.cdp.connected, true);

    const saveRes = await fetch(`${close.origin}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-sidecar-token': 'secret-token-xyz'
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        apiKey: 'sk-private-key-99998888',
        triggerMode: 'on-visit'
      })
    });
    assert.equal(saveRes.status, 200);
    const saveData = await saveRes.json();
    assert.equal(saveData.ok, true);
    assert.equal(saveData.config.hasApiKey, true);
    assert.equal('apiKey' in saveData.config, false);
    assert.equal(changedCalls, 1);
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('static security audit: zero innerHTML, outerHTML, insertAdjacentHTML, or eval in runtime source', () => {
  const files = [
    'lib/client-ui.js',
    'lib/sidecar-web-ui.mjs',
    'lib/cdp-host.mjs',
    'lib/ai-client.mjs',
    'lib/cards-generator.mjs',
    'lib/config-store.mjs',
    'lib/paths.mjs',
    'sidecars/followup-cards/main.mjs'
  ];
  const forbidden = /\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b/;
  for (const rel of files) {
    const src = readFileSync(resolve(rel), 'utf8');
    assert.equal(forbidden.test(src), false, `Forbidden DOM/eval pattern found in ${rel}`);
  }
});
