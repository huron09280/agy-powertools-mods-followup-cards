import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { modPaths } from './paths.mjs';

export const SUPPORTED_PROTOCOLS = Object.freeze([
  'openai',
  'openai-responses',
  'anthropic',
  'gemini'
]);

export const SUPPORTED_TRIGGER_MODES = Object.freeze([
  'on-reply-complete',
  'on-visit'
]);

export const SUPPORTED_LANGUAGES = Object.freeze([
  'auto',
  'zh-CN',
  'en'
]);

export const DEFAULT_BASE_URLS = Object.freeze({
  openai: 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com'
});

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  syncPowertoolsPredictModel: false,
  protocol: 'openai',
  baseUrl: DEFAULT_BASE_URLS.openai,
  model: '',
  reasoningEffort: '',
  apiKey: '',
  apiKeyEnv: '',
  triggerMode: 'on-reply-complete',
  language: 'auto',
  maxCards: 3,
  timeoutMs: 45000
});

const SUPPORTED_EFFORTS = Object.freeze(['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export function isLoopbackBaseUrl(raw) {
  try {
    const parsed = new URL(String(raw || '').trim());
    return ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  } catch {
    return false;
  }
}

export function normalizeBaseUrl(raw, protocol = 'openai') {
  const rawStr = String(raw || '');
  if (CONTROL_CHAR_RE.test(rawStr)) {
    throw new Error('Base URL contains invalid control characters');
  }
  const trimmed = rawStr.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_BASE_URLS[protocol] || DEFAULT_BASE_URLS.openai;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid base URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Base URL must use http or https');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Base URL must not embed credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Base URL must not include query parameters or hash fragments');
  }
  return trimmed;
}

export function sanitizeConfigPatch(patch, base = DEFAULT_CONFIG) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Invalid configuration payload');
  }
  const next = { ...DEFAULT_CONFIG, ...base };
  if ('enabled' in patch) {
    if (typeof patch.enabled !== 'boolean') throw new Error('enabled must be a boolean');
    next.enabled = patch.enabled;
  }
  if ('syncPowertoolsPredictModel' in patch) {
    if (typeof patch.syncPowertoolsPredictModel !== 'boolean') {
      throw new Error('syncPowertoolsPredictModel must be a boolean');
    }
    next.syncPowertoolsPredictModel = patch.syncPowertoolsPredictModel;
  }
  if ('protocol' in patch) {
    const p = String(patch.protocol || '').trim().toLowerCase();
    if (!SUPPORTED_PROTOCOLS.includes(p)) throw new Error(`Unsupported protocol: ${p}`);
    next.protocol = p;
  }
  if ('baseUrl' in patch) {
    next.baseUrl = normalizeBaseUrl(patch.baseUrl, next.protocol);
  } else {
    next.baseUrl = normalizeBaseUrl(next.baseUrl, next.protocol);
  }
  if ('model' in patch) {
    const rawStr = String(patch.model || '');
    if (CONTROL_CHAR_RE.test(rawStr)) throw new Error('Model name contains invalid control characters');
    next.model = rawStr.trim().slice(0, 160);
  }
  if ('reasoningEffort' in patch) {
    const eff = String(patch.reasoningEffort || '').trim().toLowerCase();
    if (!SUPPORTED_EFFORTS.includes(eff)) throw new Error(`Unsupported reasoningEffort: ${eff}`);
    next.reasoningEffort = eff;
  }
  if ('apiKey' in patch) {
    const rawStr = String(patch.apiKey || '');
    if (CONTROL_CHAR_RE.test(rawStr)) throw new Error('API key contains invalid control characters');
    const rawKey = rawStr.trim();
    if (rawKey.length > 512) throw new Error('API key is too long');
    next.apiKey = rawKey;
  }
  if ('apiKeyEnv' in patch) {
    const rawEnv = String(patch.apiKeyEnv || '').trim();
    if (rawEnv && !ENV_NAME_RE.test(rawEnv)) {
      throw new Error('apiKeyEnv must be an uppercase environment variable name (e.g. OPENAI_API_KEY)');
    }
    next.apiKeyEnv = rawEnv;
  }
  if ('triggerMode' in patch) {
    const mode = String(patch.triggerMode || '').trim();
    if (!SUPPORTED_TRIGGER_MODES.includes(mode)) throw new Error(`Unsupported triggerMode: ${mode}`);
    next.triggerMode = mode;
  }
  if ('language' in patch) {
    const lang = String(patch.language || '').trim();
    if (!SUPPORTED_LANGUAGES.includes(lang)) throw new Error(`Unsupported language: ${lang}`);
    next.language = lang;
  }
  if ('maxCards' in patch) {
    const n = Number(patch.maxCards);
    if (!Number.isInteger(n) || n < 1 || n > 4) throw new Error('maxCards must be an integer between 1 and 4');
    next.maxCards = n;
  }
  if ('timeoutMs' in patch) {
    const ms = Number(patch.timeoutMs);
    if (!Number.isFinite(ms) || ms < 3000 || ms > 120000) throw new Error('timeoutMs must be between 3000 and 120000');
    next.timeoutMs = Math.round(ms);
  }
  return next;
}

export function resolveEffectiveApiKey(config, env = process.env) {
  const envName = String(config?.apiKeyEnv || '').trim();
  if (envName && ENV_NAME_RE.test(envName)) {
    const fromEnv = String(env?.[envName] || '').trim();
    if (fromEnv) return { apiKey: fromEnv, source: `env:${envName}` };
  }
  const direct = String(config?.apiKey || '').trim();
  if (direct) return { apiKey: direct, source: 'config' };
  return { apiKey: '', source: 'none' };
}

export function maskSecret(secret) {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

/**
 * Read-only model selection import from Agy Powertools settings.json + ai-providers.json.
 * Reads ONLY non-secret fields (betaAiPredictModel / betaAiModel / betaAiPredictEffort and
 * provider protocol/baseUrl). Never reads API keys or OS keyrings.
 */
export function readPowertoolsPredictModelRef({
  settingsPath = modPaths().powertoolsSettingsPath,
  providersPath = modPaths().powertoolsProvidersPath
} = {}) {
  try {
    if (!settingsPath || !existsSync(settingsPath)) return null;
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
    const ref = String(settings.betaAiPredictModel || settings.betaAiModel || '').trim();
    if (!ref) return null;
    const sepIdx = ref.indexOf('::');
    if (sepIdx <= 0) return null;
    const providerId = ref.slice(0, sepIdx).trim();
    const model = ref.slice(sepIdx + 2).trim().slice(0, 160);
    if (!providerId || !model || CONTROL_CHAR_RE.test(model)) return null;

    const providers = readPowertoolsProviderMetadata(providersPath);
    const provider = providers.find(p => p.id === providerId);
    if (!provider) return null;

    const rawEffort = String(settings.betaAiPredictEffort || '').trim().toLowerCase();
    const reasoningEffort = SUPPORTED_EFFORTS.includes(rawEffort) ? rawEffort : '';

    return {
      providerId: provider.id,
      providerName: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      model,
      reasoningEffort
    };
  } catch {
    return null;
  }
}

export function resolveEffectiveRuntimeConfig(config, {
  env = process.env,
  settingsPath = modPaths().powertoolsSettingsPath,
  providersPath = modPaths().powertoolsProvidersPath
} = {}) {
  const base = { ...DEFAULT_CONFIG, ...(config || {}) };
  let effective = { ...base, syncedFromPowertools: false, syncedProviderName: '' };

  if (base.syncPowertoolsPredictModel) {
    const synced = readPowertoolsPredictModelRef({ settingsPath, providersPath });
    if (synced) {
      const savedOrigin = (() => { try { return new URL(base.baseUrl).origin; } catch { return ''; } })();
      const nextOrigin = (() => { try { return new URL(synced.baseUrl).origin; } catch { return ''; } })();
      const sameOrigin = Boolean(savedOrigin && nextOrigin && savedOrigin === nextOrigin);
      effective = {
        ...effective,
        protocol: synced.protocol,
        baseUrl: synced.baseUrl,
        model: synced.model,
        reasoningEffort: synced.reasoningEffort,
        // Preserve same-origin key safety: never forward saved key to a different remote origin.
        apiKey: sameOrigin ? base.apiKey : '',
        syncedFromPowertools: true,
        syncedProviderName: synced.providerName
      };
    }
  }

  const { apiKey, source } = resolveEffectiveApiKey(effective, env);
  return {
    config: effective,
    apiKey,
    apiKeySource: source
  };
}

export function toPublicConfig(config, env = process.env, syncPaths = null) {
  const resolved = syncPaths
    ? resolveEffectiveRuntimeConfig(config, { env, ...syncPaths })
    : (() => {
        const { apiKey, source } = resolveEffectiveApiKey(config, env);
        return {
          config: { ...DEFAULT_CONFIG, ...config, syncedFromPowertools: false, syncedProviderName: '' },
          apiKey,
          apiKeySource: source
        };
      })();
  const eff = resolved.config;
  const loopback = isLoopbackBaseUrl(eff.baseUrl);
  return {
    enabled: eff.enabled !== false,
    syncPowertoolsPredictModel: Boolean(eff.syncPowertoolsPredictModel),
    syncedFromPowertools: Boolean(eff.syncedFromPowertools),
    syncedProviderName: eff.syncedProviderName || '',
    ready: Boolean(eff.model && (resolved.apiKey || loopback)),
    protocol: eff.protocol,
    baseUrl: eff.baseUrl,
    model: eff.model,
    reasoningEffort: eff.reasoningEffort || '',
    hasApiKey: Boolean(resolved.apiKey),
    isLoopback: loopback,
    apiKeySource: resolved.apiKeySource,
    apiKeyHint: resolved.apiKeySource === 'config' ? maskSecret(eff.apiKey) : '',
    apiKeyEnv: eff.apiKeyEnv || '',
    triggerMode: eff.triggerMode,
    language: eff.language,
    maxCards: eff.maxCards,
    timeoutMs: eff.timeoutMs
  };
}

function atomicWriteJson(filePath, data, { mode = 0o600 } = {}) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode });
  try { chmodSync(tmpPath, mode); } catch {}
  renameSync(tmpPath, filePath);
  try { chmodSync(filePath, mode); } catch {}
}

/**
 * Read-only metadata import from Agy Powertools ai-providers.json (non-secret fields only).
 * Never touches OS keyrings or Powertools credentials.
 */
export function readPowertoolsProviderMetadata(filePath = modPaths().powertoolsProvidersPath) {
  try {
    if (!filePath || !existsSync(filePath)) return [];
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.providers) ? raw.providers : []);
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const protocol = String(item.protocol || '').trim().toLowerCase();
      if (!SUPPORTED_PROTOCOLS.includes(protocol)) continue;
      let baseUrl = '';
      try {
        baseUrl = normalizeBaseUrl(item.baseUrl, protocol);
      } catch {
        continue;
      }
      const models = Array.isArray(item.models)
        ? item.models
            .map(m => (typeof m === 'string' ? m.trim() : String(m?.id || m?.model || m?.name || '').trim()))
            .filter(Boolean)
            .slice(0, 64)
        : [];
      out.push({
        id: String(item.id || '').trim().slice(0, 64),
        name: String(item.name || item.id || protocol).trim().slice(0, 80),
        protocol,
        baseUrl,
        models
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function createConfigStore(configPath = modPaths().configPath) {
  let current = { ...DEFAULT_CONFIG };
  let lastMtimeMs = 0;

  function loadIfChanged() {
    try {
      if (!existsSync(configPath)) return;
      const mtimeMs = statSync(configPath).mtimeMs || 0;
      if (mtimeMs && mtimeMs === lastMtimeMs) return;
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      current = sanitizeConfigPatch(parsed, DEFAULT_CONFIG);
      lastMtimeMs = mtimeMs;
    } catch {}
  }

  loadIfChanged();

  return {
    path: configPath,
    get() {
      loadIfChanged();
      return { ...current };
    },
    set(patch) {
      loadIfChanged();
      const next = sanitizeConfigPatch(patch, current);
      atomicWriteJson(configPath, next, { mode: 0o600 });
      current = next;
      try { lastMtimeMs = statSync(configPath).mtimeMs || 0; } catch {}
      return { ...current };
    },
    clearApiKey() {
      return this.set({ apiKey: '' });
    }
  };
}
