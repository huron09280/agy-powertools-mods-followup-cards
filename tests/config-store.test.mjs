import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createConfigStore,
  normalizeBaseUrl,
  readPowertoolsProviderMetadata,
  resolveEffectiveApiKey,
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

test('normalizeBaseUrl rejects non-http protocols and embedded credentials', () => {
  assert.throws(() => normalizeBaseUrl('file:///etc/passwd'), /http or https/);
  assert.throws(() => normalizeBaseUrl('https://user:pass@api.example.com/v1'), /credentials/);
  assert.equal(normalizeBaseUrl('https://api.example.com/v1///'), 'https://api.example.com/v1');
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
