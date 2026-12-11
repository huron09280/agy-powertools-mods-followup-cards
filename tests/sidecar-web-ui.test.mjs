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

test('sidecar web UI fails closed with empty token, sets security headers, and blocks cross-origin key reuse on /api/test', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-sec-'));
  const store = createConfigStore(join(dir, 'config.json'));
  store.set({
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-openai-origin-secret-123456'
  });

  // 1. Fail-closed when token is empty
  const closeNoToken = await startSidecarWebUi({
    port: 0,
    token: '',
    version: '1.0.4',
    configStore: store,
    env: { __PTMOD_ALLOW_EPHEMERAL_PORT: '1' }
  });
  try {
    const res = await fetch(`${closeNoToken.origin}/api/status`);
    assert.equal(res.status, 401);
  } finally {
    await closeNoToken();
  }

  // 2. Security headers & cross-origin key isolation on /api/test
  const capturedHeaders = [];
  const closeAuth = await startSidecarWebUi({
    port: 0,
    token: 'tok-sec',
    version: '1.0.4',
    configStore: store,
    env: { __PTMOD_ALLOW_EPHEMERAL_PORT: '1' },
    fetcher: async (url, init) => {
      capturedHeaders.push({ url, headers: init.headers });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'OK' } }] })
      };
    }
  });
  try {
    const htmlRes = await fetch(`${closeAuth.origin}/`);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
    assert.match(String(htmlRes.headers.get('content-security-policy') || ''), /default-src 'self'/);

    // Different origin without explicit key must NOT leak saved OpenAI key
    const crossRes = await fetch(`${closeAuth.origin}/api/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-sec' },
      body: JSON.stringify({ baseUrl: 'https://evil.example.com/v1', model: 'gpt-4o-mini' })
    });
    assert.equal(crossRes.status, 400);
    assert.equal(capturedHeaders.length, 0, 'must not send saved key to a different origin');

    // Same origin reuses saved key cleanly
    const sameRes = await fetch(`${closeAuth.origin}/api/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-sec' },
      body: JSON.stringify({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' })
    });
    assert.equal(sameRes.status, 200);
    assert.equal(capturedHeaders.length, 1);
    assert.equal(capturedHeaders[0].headers.Authorization, 'Bearer sk-openai-origin-secret-123456');
  } finally {
    await closeAuth();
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
