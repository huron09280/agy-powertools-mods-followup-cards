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
  normalizeBaseUrl,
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
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    req.on('data', chunk => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        finish(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) { finish(null, {}); return; }
      try { finish(null, JSON.parse(raw)); }
      catch { finish(new Error('Invalid JSON payload')); }
    });
    req.on('error', err => finish(err));
  });
}

export function renderSettingsHtml({ version = '1.0.0' } = {}) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>追问建议卡片</title>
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
      const statusBadge = el('span', { className: 'badge', textContent: '检测中...' });
      const statusHint = el('p', { className: 'hint', textContent: '' });
      const enabledChk = el('input', { type: 'checkbox' });
      const syncPtChk = el('input', { type: 'checkbox' });
      const syncPtHint = el('p', { className: 'hint', textContent: '' });
      const importSel = el('select');
      const protocolSel = el('select', {}, PROTOCOLS.map(p => el('option', { value: p, textContent: p })));
      const baseUrlInput = el('input', { type: 'text', placeholder: 'https://api.openai.com/v1' });
      const modelInput = el('input', { type: 'text', placeholder: '例如 gpt-4o-mini / deepseek-chat' });
      const apiKeyInput = el('input', { type: 'password', placeholder: '留空则保持已保存的密钥不变' });
      const apiKeyEnvInput = el('input', { type: 'text', placeholder: '可选环境变量名，例如 OPENAI_API_KEY' });
      const triggerSel = el('select', {}, [
        el('option', { value: TRIGGER_MODES[0], textContent: '回复完成后自动生成 + 手动刷新（推荐）' }),
        el('option', { value: TRIGGER_MODES[1], textContent: '切入历史对话停留 0.35 秒也自动生成' })
      ]);
      const langSel = el('select', {}, [
        el('option', { value: LANGUAGES[0], textContent: '自动（跟随当前对话语言）' }),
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
        setMsg('已从 Powertools 预填接口地址与模型（API Key 需在此独立填写）。');
      });
      protocolSel.addEventListener('change', () => {
        if (!baseUrlInput.value.trim()) baseUrlInput.value = BASE_URLS[protocolSel.value] || '';
      });

      const saveBtn = el('button', {
        className: 'primary',
        textContent: '保存设置',
        onClick: async () => {
          saveBtn.disabled = true;
          setMsg('正在保存...');
          try {
            const patch = {
              enabled: enabledChk.checked,
              syncPowertoolsPredictModel: syncPtChk.checked,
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
            if (!res.ok || !data.ok) throw new Error(data.error || '保存失败');
            apiKeyInput.value = '';
            applyConfig(data.config);
            setMsg('保存成功。', 'ok');
          } catch (err) {
            setMsg(err.message || '保存失败', 'err');
          } finally {
            saveBtn.disabled = false;
          }
        }
      });

      const testBtn = el('button', {
        textContent: '测试连接',
        onClick: async () => {
          testBtn.disabled = true;
          setMsg('正在测试连接...');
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
            if (!res.ok || !data.ok) throw new Error(data.error || '连接失败');
            setMsg('连接成功（耗时 ' + data.latencyMs + ' ms）。', 'ok');
          } catch (err) {
            setMsg(err.message || '连接失败', 'err');
          } finally {
            testBtn.disabled = false;
          }
        }
      });

      const clearKeyBtn = el('button', {
        textContent: '清除已存密钥',
        onClick: async () => {
          const res = await fetch('/api/config', { method: 'POST', headers: headers(), body: JSON.stringify({ apiKey: '' }) });
          const data = await res.json();
          if (res.ok && data.ok) {
            applyConfig(data.config);
            setMsg('已清除保存的 API Key。', 'ok');
          }
        }
      });

      function applyConfig(cfg) {
        enabledChk.checked = cfg.enabled !== false;
        syncPtChk.checked = Boolean(cfg.syncPowertoolsPredictModel);
        if (cfg.syncedFromPowertools) {
          syncPtHint.textContent = '当前已跟随 Powertools 意图预测模型：' + cfg.model + (cfg.reasoningEffort ? ' (' + cfg.reasoningEffort + ')' : '') + (cfg.syncedProviderName ? ' / ' + cfg.syncedProviderName : '');
        } else if (cfg.syncPowertoolsPredictModel) {
          syncPtHint.textContent = '已开启跟随，但未在 Powertools 设置中检测到可用的意图预测模型，回退使用下方配置。';
        } else {
          syncPtHint.textContent = '开启后将实时只读跟随 Powertools「意图预测模型」与接口地址（绝不读取系统钥匙串密钥）。';
        }
        protocolSel.value = cfg.protocol || 'openai';
        baseUrlInput.value = cfg.baseUrl || BASE_URLS[protocolSel.value] || '';
        modelInput.value = cfg.model || '';
        apiKeyEnvInput.value = cfg.apiKeyEnv || '';
        apiKeyInput.placeholder = cfg.hasApiKey
          ? ('已配置（' + (cfg.apiKeyHint || cfg.apiKeySource) + '）- 留空保持不变')
          : '请输入 API Key';
        triggerSel.value = cfg.triggerMode || 'on-reply-complete';
        langSel.value = cfg.language || 'auto';
      }

      app.appendChild(el('div', { className: 'card' }, [
        el('h1', {}, ['追问建议卡片 v' + VERSION, statusBadge]),
        statusHint,
        el('div', { className: 'row' }, [
          el('span', { textContent: '启用回复下方追问建议卡片' }),
          enabledChk
        ]),
        el('div', { className: 'row' }, [
          el('span', { textContent: '自动跟随 Powertools 意图预测模型' }),
          syncPtChk
        ]),
        syncPtHint
      ]));

      app.appendChild(el('div', { className: 'card' }, [
        el('label', {}, ['从 Powertools 供应商预填（仅只读非敏感元数据）', importSel]),
        el('label', {}, ['接口协议', protocolSel]),
        el('label', {}, ['接口地址（Base URL）', baseUrlInput]),
        el('label', {}, ['模型名称', modelInput]),
        el('label', {}, ['API Key（以 0600 权限独立保存在本插件目录）', apiKeyInput]),
        el('label', {}, ['或从系统环境变量读取 API Key', apiKeyEnvInput]),
        el('label', {}, ['触发时机', triggerSel]),
        el('label', {}, ['建议卡片语言', langSel]),
        el('div', { className: 'actions' }, [saveBtn, testBtn, clearKeyBtn]),
        msgEl
      ]));

      async function loadState() {
        try {
          const res = await fetch('/api/status', { headers: headers() });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || '加载状态失败');
          applyConfig(data.config);
          if (data.cdp?.connected) {
            statusBadge.textContent = '已连接（' + data.cdp.attachedWindows + ' 个窗口）';
            statusBadge.className = 'badge ok';
            statusHint.textContent = '已挂载到回复底栏下方，与 Agy Powertools 和平共存，未改动其任何文件。';
          } else {
            statusBadge.textContent = '等待 Antigravity 调试端口';
            statusBadge.className = 'badge';
            statusHint.textContent = data.cdp?.lastError || '请先通过 Agy Powertools 或 --remote-debugging-port 启动 Antigravity。';
          }
          importedProviders = Array.isArray(data.powertoolsProviders) ? data.powertoolsProviders : [];
          while (importSel.firstChild) importSel.removeChild(importSel.firstChild);
          importSel.appendChild(el('option', { value: '', textContent: importedProviders.length ? '-- 选择 Powertools 供应商一键预填 --' : '-- 未检测到 Powertools 供应商 --' }));
          importedProviders.forEach((p, idx) => {
            importSel.appendChild(el('option', { value: String(idx), textContent: p.name + ' (' + p.protocol + ')' }));
          });
        } catch (err) {
          setMsg(err.message || '状态加载异常', 'err');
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
  powertoolsSettingsPath,
  powertoolsProvidersPath,
  env = process.env,
  fetcher = globalThis.fetch
} = {}) {
  const syncPaths = { settingsPath: powertoolsSettingsPath, providersPath: powertoolsProvidersPath };
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.resolve(async () => {});
  }
  if (port === 0 && !env.__PTMOD_ALLOW_EPHEMERAL_PORT) {
    return Promise.resolve(async () => {});
  }

  const preloadJs = findPreloadJs(env);
  const cleanToken = String(token || '').trim();

  const isAuthorized = (req, url) => {
    if (!cleanToken) return false;
    const rawHeader = req.headers['x-sidecar-token'];
    const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(cleanToken, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const baseSecurityHeaders = {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store'
  };

  const json = (res, status, payload) => {
    res.writeHead(status, {
      ...baseSecurityHeaders,
      'Content-Type': 'application/json; charset=utf-8'
    });
    res.end(JSON.stringify(payload));
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, {
        ...baseSecurityHeaders,
        'Content-Type': 'application/javascript; charset=utf-8'
      });
      res.end(preloadJs);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {
        ...baseSecurityHeaders,
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
        'Content-Type': 'text/html; charset=utf-8'
      });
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
        config: toPublicConfig(cfg, env, syncPaths),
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
        json(res, 200, { ok: true, config: toPublicConfig(saved, env, syncPaths) });
      } catch (err) {
        json(res, 400, { ok: false, error: err?.message || 'Invalid settings' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/test') {
      try {
        const body = await readJsonBody(req);
        const current = configStore.get();
        const nextProtocol = body.protocol ? String(body.protocol).trim().toLowerCase() : current.protocol;
        const nextBaseUrl = body.baseUrl
          ? normalizeBaseUrl(body.baseUrl, nextProtocol)
          : current.baseUrl;
        const savedOrigin = (() => { try { return new URL(current.baseUrl).origin; } catch { return ''; } })();
        const nextOrigin = (() => { try { return new URL(nextBaseUrl).origin; } catch { return ''; } })();
        const explicitKey = typeof body.apiKey === 'string' && body.apiKey.trim();
        const sameOrigin = Boolean(savedOrigin && nextOrigin && savedOrigin === nextOrigin);

        const merged = {
          ...current,
          protocol: nextProtocol,
          baseUrl: nextBaseUrl,
          ...(body.model ? { model: String(body.model).trim() } : {}),
          // Never forward a previously saved API key to a different origin unless explicitly supplied.
          apiKey: explicitKey ? body.apiKey.trim() : (sameOrigin ? current.apiKey : ''),
          apiKeyEnv: 'apiKeyEnv' in body ? String(body.apiKeyEnv || '').trim() : (sameOrigin ? current.apiKeyEnv : '')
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
