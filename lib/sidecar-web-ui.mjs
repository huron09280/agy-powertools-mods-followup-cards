import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_BASE_URLS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_PROTOCOLS,
  SUPPORTED_TRIGGER_MODES,
  readPowertoolsProviderMetadata,
  resolveEffectiveApiKey,
  toPublicConfig
} from './config-store.mjs';
import { testConnection } from './ai-client.mjs';

function findPreloadJs(env = process.env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR && join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) {
      try { return readFileSync(p, 'utf8'); } catch {}
    }
  }
  return '';
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('Invalid JSON payload')); }
    });
    req.on('error', reject);
  });
}

export function renderSettingsHtml({ version = '1.0.0' } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Follow-up Suggestion Cards</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--background, #f8f9fa);
      --card-bg: var(--card, #ffffff);
      --fg: var(--foreground, #18181b);
      --muted: var(--muted-foreground, #71717a);
      --bd: var(--border, rgba(0, 0, 0, 0.1));
      --accent: var(--primary, #2563eb);
      --ok: var(--success, #16a34a);
      --err: var(--error, #dc2626);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: var(--background, #141416);
        --card-bg: var(--card, #1d1d20);
        --fg: var(--foreground, #f4f4f5);
        --muted: var(--muted-foreground, #a1a1aa);
        --bd: var(--border, rgba(255, 255, 255, 0.12));
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      background: var(--bg);
      color: var(--fg);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .wrap { max-width: 520px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--bd);
      border-radius: 12px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    h1 { margin: 0; font-size: 15px; font-weight: 600; display: flex; align-items: center; justify-content: space-between; }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--bd);
      color: var(--muted);
    }
    .badge.ok { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); }
    .hint { color: var(--muted); font-size: 12px; margin: 0; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 500; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    input[type="text"], input[type="password"], select {
      width: 100%;
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid var(--bd);
      background: transparent;
      color: var(--fg);
      font: inherit;
    }
    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    button {
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--bd);
      background: transparent;
      color: var(--fg);
      font: inherit;
      font-weight: 500;
      cursor: pointer;
    }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .msg { font-size: 12px; min-height: 18px; }
    .msg.ok { color: var(--ok); }
    .msg.err { color: var(--err); }
  </style>
</head>
<body>
  <div id="app" class="wrap"></div>
  <script>
    (() => {
      const VERSION = ${JSON.stringify(version)};
      const PROTOCOLS = ${JSON.stringify(SUPPORTED_PROTOCOLS)};
      const BASE_URLS = ${JSON.stringify(DEFAULT_BASE_URLS)};
      const TRIGGER_MODES = ${JSON.stringify(SUPPORTED_TRIGGER_MODES)};
      const LANGUAGES = ${JSON.stringify(SUPPORTED_LANGUAGES)};
      const token = new URLSearchParams(location.search).get('token') || '';
      const headers = () => ({
        'Content-Type': 'application/json',
        ...(token ? { 'x-sidecar-token': token } : {})
      });
      const el = (tag, props = {}, children = []) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
          if (k === 'className') node.className = v;
          else if (k === 'textContent') node.textContent = v;
          else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
          else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
        }
        for (const c of children) {
          if (typeof c === 'string') node.appendChild(document.createTextNode(c));
          else if (c) node.appendChild(c);
        }
        return node;
      };

      const app = document.getElementById('app');
      const statusBadge = el('span', { className: 'badge', textContent: 'Checking...' });
      const statusHint = el('p', { className: 'hint', textContent: '' });
      const enabledChk = el('input', { type: 'checkbox' });
      const importSel = el('select');
      const protocolSel = el('select', {}, PROTOCOLS.map(p => el('option', { value: p, textContent: p })));
      const baseUrlInput = el('input', { type: 'text', placeholder: 'https://api.openai.com/v1' });
      const modelInput = el('input', { type: 'text', placeholder: 'e.g. gpt-4o-mini / deepseek-chat' });
      const apiKeyInput = el('input', { type: 'password', placeholder: 'Leave blank to keep saved key' });
      const apiKeyEnvInput = el('input', { type: 'text', placeholder: 'Optional env var, e.g. OPENAI_API_KEY' });
      const triggerSel = el('select', {}, [
        el('option', { value: TRIGGER_MODES[0], textContent: 'On reply complete + manual refresh (Recommended)' }),
        el('option', { value: TRIGGER_MODES[1], textContent: 'Also auto-generate after 0.35s when opening old chats' })
      ]);
      const langSel = el('select', {}, [
        el('option', { value: LANGUAGES[0], textContent: 'Auto (follow conversation)' }),
        el('option', { value: LANGUAGES[1], textContent: '简体中文 (zh-CN)' }),
        el('option', { value: LANGUAGES[2], textContent: 'English (en)' })
      ]);
      const msgEl = el('div', { className: 'msg' });

      const setMsg = (text, kind = '') => {
        msgEl.textContent = text;
        msgEl.className = kind ? 'msg ' + kind : 'msg';
      };

      let importedProviders = [];
      importSel.addEventListener('change', () => {
        const idx = Number(importSel.value);
        const item = importedProviders[idx];
        if (!item) return;
        protocolSel.value = item.protocol;
        baseUrlInput.value = item.baseUrl;
        if (item.models && item.models[0]) modelInput.value = item.models[0];
        setMsg('Prefilled endpoint metadata from Powertools (API key must be entered independently).');
      });
      protocolSel.addEventListener('change', () => {
        if (!baseUrlInput.value.trim()) baseUrlInput.value = BASE_URLS[protocolSel.value] || '';
      });

      const saveBtn = el('button', {
        className: 'primary',
        textContent: 'Save Settings',
        onClick: async () => {
          saveBtn.disabled = true;
          setMsg('Saving...');
          try {
            const patch = {
              enabled: enabledChk.checked,
              protocol: protocolSel.value,
              baseUrl: baseUrlInput.value.trim(),
              model: modelInput.value.trim(),
              apiKeyEnv: apiKeyEnvInput.value.trim(),
              triggerMode: triggerSel.value,
              language: langSel.value
            };
            if (apiKeyInput.value.trim()) patch.apiKey = apiKeyInput.value.trim();
            const res = await fetch('/api/config', { method: 'POST', headers: headers(), body: JSON.stringify(patch) });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'Save failed');
            apiKeyInput.value = '';
            applyConfig(data.config);
            setMsg('Saved successfully.', 'ok');
          } catch (err) {
            setMsg(err.message || 'Save failed', 'err');
          } finally {
            saveBtn.disabled = false;
          }
        }
      });

      const testBtn = el('button', {
        textContent: 'Test Connection',
        onClick: async () => {
          testBtn.disabled = true;
          setMsg('Testing connection...');
          try {
            const payload = {
              protocol: protocolSel.value,
              baseUrl: baseUrlInput.value.trim(),
              model: modelInput.value.trim(),
              apiKeyEnv: apiKeyEnvInput.value.trim()
            };
            if (apiKeyInput.value.trim()) payload.apiKey = apiKeyInput.value.trim();
            const res = await fetch('/api/test', { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
            const data = await res.json();
            if (!res.ok || !data.ok) throw new Error(data.error || 'Connection failed');
            setMsg('Connected (' + data.latencyMs + ' ms).', 'ok');
          } catch (err) {
            setMsg(err.message || 'Connection failed', 'err');
          } finally {
            testBtn.disabled = false;
          }
        }
      });

      const clearKeyBtn = el('button', {
        textContent: 'Clear Saved Key',
        onClick: async () => {
          const res = await fetch('/api/config', { method: 'POST', headers: headers(), body: JSON.stringify({ apiKey: '' }) });
          const data = await res.json();
          if (res.ok && data.ok) {
            applyConfig(data.config);
            setMsg('Saved API key cleared.', 'ok');
          }
        }
      });

      function applyConfig(cfg) {
        enabledChk.checked = cfg.enabled !== false;
        protocolSel.value = cfg.protocol || 'openai';
        baseUrlInput.value = cfg.baseUrl || BASE_URLS[protocolSel.value] || '';
        modelInput.value = cfg.model || '';
        apiKeyEnvInput.value = cfg.apiKeyEnv || '';
        apiKeyInput.placeholder = cfg.hasApiKey
          ? ('Configured (' + (cfg.apiKeyHint || cfg.apiKeySource) + ') - leave blank to keep')
          : 'Enter your API key';
        triggerSel.value = cfg.triggerMode || 'on-reply-complete';
        langSel.value = cfg.language || 'auto';
      }

      app.appendChild(el('div', { className: 'card' }, [
        el('h1', {}, ['Follow-up Cards v' + VERSION, statusBadge]),
        statusHint,
        el('div', { className: 'row' }, [
          el('span', { textContent: 'Enable follow-up suggestion cards' }),
          enabledChk
        ])
      ]));

      app.appendChild(el('div', { className: 'card' }, [
        el('label', {}, ['Prefill from Agy Powertools providers (read-only metadata)', importSel]),
        el('label', {}, ['Protocol', protocolSel]),
        el('label', {}, ['Base URL', baseUrlInput]),
        el('label', {}, ['Model', modelInput]),
        el('label', {}, ['API Key (stored privately with 0600 permissions)', apiKeyInput]),
        el('label', {}, ['Or read API Key from Environment Variable', apiKeyEnvInput]),
        el('label', {}, ['Trigger Mode', triggerSel]),
        el('label', {}, ['Card Language', langSel]),
        el('div', { className: 'actions' }, [saveBtn, testBtn, clearKeyBtn]),
        msgEl
      ]));

      async function loadState() {
        try {
          const res = await fetch('/api/status', { headers: headers() });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to load status');
          applyConfig(data.config);
          if (data.cdp?.connected) {
            statusBadge.textContent = 'Connected (' + data.cdp.attachedWindows + ' window)';
            statusBadge.className = 'badge ok';
            statusHint.textContent = 'Mounted below replies alongside Agy Powertools without touching Powertools files.';
          } else {
            statusBadge.textContent = 'Waiting for Antigravity CDP';
            statusBadge.className = 'badge';
            statusHint.textContent = data.cdp?.lastError || 'Start Antigravity with Agy Powertools or --remote-debugging-port.';
          }
          importedProviders = Array.isArray(data.powertoolsProviders) ? data.powertoolsProviders : [];
          while (importSel.firstChild) importSel.removeChild(importSel.firstChild);
          importSel.appendChild(el('option', { value: '', textContent: importedProviders.length ? '-- Select a Powertools provider to prefill --' : '-- No Powertools providers found --' }));
          importedProviders.forEach((p, idx) => {
            importSel.appendChild(el('option', { value: String(idx), textContent: p.name + ' (' + p.protocol + ')' }));
          });
        } catch (err) {
          setMsg(err.message || 'Status error', 'err');
        }
      }

      void loadState();
    })();
  </script>
</body>
</html>`;
}

export function startSidecarWebUi({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0),
  token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
  version = '1.0.0',
  configStore,
  getCdpStatus = () => ({ connected: false, attachedWindows: 0, lastError: '' }),
  onConfigChanged = () => {},
  powertoolsProvidersPath,
  env = process.env,
  fetcher = globalThis.fetch
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.resolve(async () => {});
  }
  if (port === 0 && !env.__PTMOD_ALLOW_EPHEMERAL_PORT) {
    return Promise.resolve(async () => {});
  }

  const preloadJs = findPreloadJs(env);
  const cleanToken = String(token || '').trim();

  const isAuthorized = (req, url) => {
    if (!cleanToken) return true;
    const rawHeader = req.headers['x-sidecar-token'];
    const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(cleanToken, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const json = (res, status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(preloadJs);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderSettingsHtml({ version }));
      return;
    }

    if (!isAuthorized(req, url)) {
      json(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const cfg = configStore.get();
      json(res, 200, {
        ok: true,
        version,
        config: toPublicConfig(cfg, env),
        cdp: getCdpStatus(),
        powertoolsProviders: readPowertoolsProviderMetadata(powertoolsProvidersPath)
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/config') {
      try {
        const body = await readJsonBody(req);
        const saved = configStore.set(body);
        await onConfigChanged(saved);
        json(res, 200, { ok: true, config: toPublicConfig(saved, env) });
      } catch (err) {
        json(res, 400, { ok: false, error: err?.message || 'Invalid settings' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/test') {
      try {
        const body = await readJsonBody(req);
        const current = configStore.get();
        const merged = {
          ...current,
          ...(body.protocol ? { protocol: body.protocol } : {}),
          ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
          ...(body.model ? { model: body.model } : {}),
          ...(body.apiKey ? { apiKey: body.apiKey } : {}),
          ...('apiKeyEnv' in body ? { apiKeyEnv: body.apiKeyEnv } : {})
        };
        const { apiKey } = resolveEffectiveApiKey(merged, env);
        const result = await testConnection({ ...merged, apiKey }, { fetcher });
        json(res, result.ok ? 200 : 400, result);
      } catch (err) {
        json(res, 400, { ok: false, error: err?.message || 'Test failed' });
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const close = () => new Promise(done => server.close(() => done()));
      close.port = typeof addr === 'object' && addr ? addr.port : port;
      close.origin = `http://127.0.0.1:${close.port}`;
      resolve(close);
    });
  });
}
