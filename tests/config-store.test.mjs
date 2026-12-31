import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  createConfigStore,
  normalizeBaseUrl,
  readPowertoolsPredictModelRef,
  readPowertoolsProviderMetadata,
  resolveEffectiveApiKey,
  resolveEffectiveRuntimeConfig,
  sanitizeConfigPatch,
  toPublicConfig
} from '../lib/config-store.mjs';

test('config store persists privately with 0600 permissions and masks secrets in public view', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-cfg-'));
  try {
    const cfgPath = join(dir, 'config.json');
    const store = createConfigStore(cfgPath);
    store.set({
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1/',
      model: 'deepseek-chat',
      apiKey: 'sk-live-secret-abcdef1234',
      triggerMode: 'on-visit'
    });

    if (process.platform !== 'win32') {
      const mode = statSync(cfgPath).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    const reloaded = createConfigStore(cfgPath).get();
    assert.equal(reloaded.baseUrl, 'https://api.example.com/v1');
    assert.equal(reloaded.model, 'deepseek-chat');
    assert.equal(reloaded.triggerMode, 'on-visit');

    const pub = toPublicConfig(reloaded, {});
    assert.equal(pub.hasApiKey, true);
    assert.equal(pub.apiKeySource, 'config');
    assert.equal(pub.apiKeyHint, 'sk-l...1234');
    assert.equal('apiKey' in pub, false);

    const envResolved = resolveEffectiveApiKey(
      { ...reloaded, apiKeyEnv: 'MY_CUSTOM_KEY' },
      { MY_CUSTOM_KEY: 'sk-from-env-9999' }
    );
    assert.equal(envResolved.apiKey, 'sk-from-env-9999');
    assert.equal(envResolved.source, 'env:MY_CUSTOM_KEY');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeBaseUrl rejects non-http protocols, embedded credentials, query/hash, and control chars', () => {
  assert.throws(() => normalizeBaseUrl('file:///etc/passwd'), /http or https/);
  assert.throws(() => normalizeBaseUrl('https://user:pass@api.example.com/v1'), /credentials/);
  assert.throws(() => normalizeBaseUrl('https://api.example.com/v1?foo=bar'), /query/);
  assert.throws(() => normalizeBaseUrl('https://api.example.com/v1#frag'), /hash/);
  assert.throws(() => normalizeBaseUrl('https://api.example.com/v1\r\n'), /control/);
  assert.equal(normalizeBaseUrl('https://api.example.com/v1///'), 'https://api.example.com/v1');

  const dir = mkdtempSync(join(tmpdir(), 'ptmod-val-'));
  try {
    const store = createConfigStore(join(dir, 'config.json'));
    assert.throws(() => store.set({ apiKey: 'sk-bad\r\nheader' }), /control/);
    const remoteNoKey = toPublicConfig(store.set({ baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '' }), {});
    assert.equal(remoteNoKey.ready, false);
    const loopbackNoKey = toPublicConfig(store.set({ baseUrl: 'http://127.0.0.1:3425', model: 'local-model', apiKey: '' }), {});
    assert.equal(loopbackNoKey.ready, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readPowertoolsProviderMetadata imports only non-secret fields read-only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-pt-'));
  try {
    const file = join(dir, 'ai-providers.json');
    writeFileSync(file, JSON.stringify([
      {
        id: 'prov_1',
        name: 'DeepSeek',
        protocol: 'openai',
        baseUrl: 'https://api.deepseek.com/v1',
        models: ['deepseek-chat', { id: 'deepseek-reasoner' }],
        apiKey: 'should-never-be-returned'
      },
      {
        id: 'bad_proto',
        protocol: 'ftp',
        baseUrl: 'ftp://bad.host'
      }
    ]));

    const list = readPowertoolsProviderMetadata(file);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'DeepSeek');
    assert.deepEqual(list[0].models, ['deepseek-chat', 'deepseek-reasoner']);
    assert.equal('apiKey' in list[0], false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('syncPowertoolsPredictModel follows Powertools predict model read-only and blocks cross-origin key forwarding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ptmod-sync-'));
  try {
    const providersPath = join(dir, 'ai-providers.json');
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(providersPath, JSON.stringify({
      providers: [
        { id: 'prov_a', name: 'Magpie', protocol: 'openai', baseUrl: 'http://127.0.0.1:3425', apiKey: 'never-read' },
        { id: 'prov_b', name: 'Other', protocol: 'openai', baseUrl: 'https://other.example.com/v1' }
      ]
    }));
    writeFileSync(settingsPath, JSON.stringify({
      betaAiModel: 'prov_a::auto/deepseek-v4-pro',
      betaAiPredictModel: 'prov_a::auto/deepseek-v4.1-flash',
      betaAiPredictEffort: 'high'
    }));

    const ref = readPowertoolsPredictModelRef({ settingsPath, providersPath });
    assert.equal(ref.model, 'auto/deepseek-v4.1-flash');
    assert.equal(ref.reasoningEffort, 'high');
    assert.equal(ref.baseUrl, 'http://127.0.0.1:3425');

    // Same origin preserves local saved key and follows model switch immediately
    const sameOrigin = resolveEffectiveRuntimeConfig({
      enabled: true,
      syncPowertoolsPredictModel: true,
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:3425',
      model: 'auto/deepseek-v4-pro',
      apiKey: 'local-key-1234'
    }, { env: {}, settingsPath, providersPath });
    assert.equal(sameOrigin.config.model, 'auto/deepseek-v4.1-flash');
    assert.equal(sameOrigin.config.reasoningEffort, 'high');
    assert.equal(sameOrigin.config.syncedFromPowertools, true);
    assert.equal(sameOrigin.apiKey, 'local-key-1234');

    // Switching Powertools to a different remote origin MUST NOT forward the old saved key
    writeFileSync(settingsPath, JSON.stringify({
      betaAiPredictModel: 'prov_b::remote-model'
    }));
    const crossOrigin = resolveEffectiveRuntimeConfig({
      enabled: true,
      syncPowertoolsPredictModel: true,
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:3425',
      model: 'auto/deepseek-v4-pro',
      apiKey: 'local-key-1234'
    }, { env: {}, settingsPath, providersPath });
    assert.equal(crossOrigin.config.model, 'remote-model');
    assert.equal(crossOrigin.apiKey, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('timeoutMs defaults to 45000 and allows up to 120000', () => {
  assert.equal(DEFAULT_CONFIG.timeoutMs, 45000);
  assert.equal(sanitizeConfigPatch({ timeoutMs: 120000 }).timeoutMs, 120000);
  assert.equal(sanitizeConfigPatch({ timeoutMs: 3000 }).timeoutMs, 3000);
  assert.throws(() => sanitizeConfigPatch({ timeoutMs: 120001 }), /timeoutMs/);
  assert.throws(() => sanitizeConfigPatch({ timeoutMs: 2999 }), /timeoutMs/);
});
