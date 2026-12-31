import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import vm from 'node:vm';
import { createConfigStore } from '../lib/config-store.mjs';
import { renderSettingsHtml, startSidecarWebUi } from '../lib/sidecar-web-ui.mjs';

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

test('POST /api/models enforces auth and same-origin key isolation and returns detected protocol and models', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-models-'));
  const store = createConfigStore(join(dir, 'config.json'));
  store.set({
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-openai-models-secret-123'
  });

  const seenAuth = [];
  const close = await startSidecarWebUi({
    port: 0,
    token: 'tok-models',
    version: '1.0.10',
    configStore: store,
    env: { __PTMOD_ALLOW_EPHEMERAL_PORT: '1' },
    fetcher: async (url, init) => {
      seenAuth.push({ url, auth: init.headers?.Authorization || '' });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          data: [
            { id: 'codex/gpt-6.3-astra', native_endpoints: ['/v1/responses'], reasoning_levels: ['low', 'high'] }
          ]
        })
      };
    }
  });
  try {
    const unauth = await fetch(`${close.origin}/api/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'https://api.openai.com/v1' })
    });
    assert.equal(unauth.status, 401);

    const cross = await fetch(`${close.origin}/api/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-models' },
      body: JSON.stringify({ baseUrl: 'https://evil.example.com/v1' })
    });
    assert.equal(cross.status, 400);
    assert.equal(seenAuth.length, 0);

    const same = await fetch(`${close.origin}/api/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-models' },
      body: JSON.stringify({ protocol: 'auto', baseUrl: 'https://api.openai.com/v1' })
    });
    assert.equal(same.status, 200);
    const data = await same.json();
    assert.equal(data.ok, true);
    assert.equal(data.protocol, 'openai');
    assert.equal(data.models[0].protocol, 'openai-responses');
    assert.deepEqual(data.models[0].reasoningLevels, ['low', 'high']);
    assert.equal(seenAuth[0].auth, 'Bearer sk-openai-models-secret-123');
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('POST /api/test honors per-request timeoutMs and reasoningEffort', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-test-opt-'));
  const store = createConfigStore(join(dir, 'config.json'));
  let seenBody = null;
  const close = await startSidecarWebUi({
    port: 0,
    token: 'tok-test-opt',
    version: '1.0.10',
    configStore: store,
    env: { __PTMOD_ALLOW_EPHEMERAL_PORT: '1' },
    fetcher: async (_url, init) => {
      seenBody = JSON.parse(init.body);
      if (seenBody.model === 'rate-limited') {
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: 'Too many requests' } })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: 'OK' } }] })
      };
    }
  });
  try {
    const okRes = await fetch(`${close.origin}/api/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-test-opt' },
      body: JSON.stringify({
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:3425/v1',
        model: 'fast-model',
        reasoningEffort: 'none',
        timeoutMs: 15000
      })
    });
    assert.equal(okRes.status, 200);
    const okData = await okRes.json();
    assert.equal(okData.ok, true);
    assert.equal(typeof okData.latencyMs, 'number');
    assert.equal(seenBody.reasoning_effort, 'none');

    const errRes = await fetch(`${close.origin}/api/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'tok-test-opt' },
      body: JSON.stringify({
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:3425/v1',
        model: 'rate-limited',
        timeoutMs: 5000
      })
    });
    assert.equal(errRes.status, 400);
    const errData = await errRes.json();
    assert.equal(errData.code, 'http-429');
  } finally {
    await close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderSettingsHtml includes scrollable picker, --fc-* tokens, batch latency UI, and valid inline script', () => {
  const html = renderSettingsHtml({ version: '1.0.10' });
  assert.equal(html.includes('--fc-muted:'), true);
  assert.equal(/--muted\s*:/.test(html), false);
  assert.equal(html.includes('grid-template-rows: minmax(0, 1fr);'), true);
  assert.equal(html.includes('测延迟'), true);
  assert.equal(html.includes('测速中…'), true);
  assert.equal(html.includes('排队中'), true);
  assert.equal(html.includes('超时'), true);
  assert.equal(html.includes('120000'), true);
  assert.equal(html.includes('scrollTop'), true);
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scriptMatches.length, 1);
  new vm.Script(scriptMatches[0][1], { filename: 'settings-ui-inline.js' });
});
