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
import { detectProtocolAndModels, testConnection } from './ai-client.mjs';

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
      --fc-bg: var(--background, #f6f7f9);
      --fc-card: var(--card, #ffffff);
      --fc-fg: var(--foreground, #18181b);
      --fc-muted: color-mix(in srgb, var(--foreground, #18181b) 58%, transparent);
      --fc-bd: color-mix(in srgb, var(--foreground, #18181b) 11%, transparent);
      --fc-bd-strong: color-mix(in srgb, var(--foreground, #18181b) 18%, transparent);
      --fc-subtle: color-mix(in srgb, var(--foreground, #18181b) 5%, transparent);
      --fc-hover: color-mix(in srgb, var(--foreground, #18181b) 9%, transparent);
      --fc-accent: var(--primary, #2563eb);
      --fc-accent-soft: color-mix(in srgb, var(--primary, #2563eb) 13%, transparent);
      --fc-ok: var(--success, #16a34a);
      --fc-warn: #d97706;
      --fc-err: var(--error, #dc2626);
      --fc-shadow: 0 10px 28px rgba(0, 0, 0, 0.10), 0 2px 6px rgba(0, 0, 0, 0.05);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --fc-bg: var(--background, #141416);
        --fc-card: var(--card, #1c1c20);
        --fc-fg: var(--foreground, #f4f4f5);
        --fc-muted: color-mix(in srgb, var(--foreground, #f4f4f5) 60%, transparent);
        --fc-bd: color-mix(in srgb, var(--foreground, #f4f4f5) 12%, transparent);
        --fc-bd-strong: color-mix(in srgb, var(--foreground, #f4f4f5) 20%, transparent);
        --fc-subtle: color-mix(in srgb, var(--foreground, #f4f4f5) 6%, transparent);
        --fc-hover: color-mix(in srgb, var(--foreground, #f4f4f5) 10%, transparent);
        --fc-warn: #f59e0b;
        --fc-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), 0 2px 8px rgba(0, 0, 0, 0.28);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: var(--fc-bg);
      color: var(--fc-fg);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Microsoft YaHei", sans-serif;
    }
    .wrap {
      max-width: 560px;
      margin: 0 auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .card {
      background: var(--fc-card);
      border: 1px solid var(--fc-bd);
      border-radius: 14px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    h1 {
      margin: 0;
      font-size: 14.5px;
      font-weight: 600;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .badge {
      font-size: 11px;
      font-weight: 500;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--fc-bd);
      color: var(--fc-muted);
      white-space: nowrap;
    }
    .badge.ok {
      color: var(--fc-ok);
      border-color: color-mix(in srgb, var(--fc-ok) 40%, transparent);
      background: color-mix(in srgb, var(--fc-ok) 8%, transparent);
    }
    .hint { color: var(--fc-muted); font-size: 12px; line-height: 1.45; margin: 0; }
    .setting-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 2px 0;
    }
    .setting-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }
    .setting-title { font-size: 13px; font-weight: 500; color: var(--fc-fg); }
    .divider { height: 1px; background: var(--fc-bd); margin: 2px 0; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; font-weight: 500; color: var(--fc-fg); }
    input[type="text"], input[type="password"], select {
      width: 100%;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid var(--fc-bd-strong);
      background: var(--fc-card);
      color: var(--fc-fg);
      font: inherit;
      outline: none;
    }
    input[type="text"]:focus, input[type="password"]:focus, select:focus {
      border-color: var(--fc-accent);
      box-shadow: 0 0 0 2px var(--fc-accent-soft);
    }
    input[type="checkbox"] {
      width: 16px;
      height: 16px;
      accent-color: var(--fc-accent);
      cursor: pointer;
      flex: 0 0 auto;
    }
    .switch {
      position: relative;
      display: inline-flex;
      align-items: center;
      width: 38px;
      height: 22px;
      flex: 0 0 auto;
      cursor: pointer;
    }
    .switch input {
      position: absolute;
      opacity: 0;
      width: 0;
      height: 0;
    }
    .switch-track {
      width: 38px;
      height: 22px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--fc-fg) 18%, transparent);
      transition: background-color 140ms ease;
      position: relative;
    }
    .switch-track::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      background: #fff;
      box-shadow: 0 1px 3px rgba(0,0,0,0.2);
      transition: transform 140ms ease;
    }
    .switch input:checked + .switch-track {
      background: var(--fc-accent);
    }
    .switch input:checked + .switch-track::after {
      transform: translateX(16px);
    }
    .switch input:focus-visible + .switch-track {
      box-shadow: 0 0 0 2px var(--fc-accent-soft);
    }

    /* Powertools-style pill trigger */
    .picker-anchor { position: relative; display: flex; flex-direction: column; gap: 8px; }
    .model-trigger {
      display: inline-flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      max-width: 100%;
      min-width: 150px;
      padding: 6px 10px 6px 12px;
      border-radius: 999px;
      border: 1px solid var(--fc-bd-strong);
      background: var(--fc-subtle);
      color: var(--fc-fg);
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 120ms ease, border-color 120ms ease;
    }
    .model-trigger:hover { background: var(--fc-hover); border-color: color-mix(in srgb, var(--fc-fg) 26%, transparent); }
    .model-trigger[aria-expanded="true"] { border-color: var(--fc-accent); box-shadow: 0 0 0 2px var(--fc-accent-soft); }
    .trigger-main { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
    .trigger-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pill-tag {
      flex: 0 0 auto;
      font-size: 10.5px;
      font-weight: 500;
      line-height: 1;
      padding: 3px 6px;
      border-radius: 999px;
      background: var(--fc-accent-soft);
      color: var(--fc-accent);
      white-space: nowrap;
    }
    .pill-tag.muted {
      background: color-mix(in srgb, var(--fc-fg) 9%, transparent);
      color: var(--fc-muted);
    }
    .trigger-chevron { flex: 0 0 auto; color: var(--fc-muted); font-size: 11px; line-height: 1; }

    /* Powertools-style 3-column picker panel */
    .picker-panel {
      display: grid;
      grid-template-columns: 44px minmax(0, 1fr) 128px;
      grid-template-rows: minmax(0, 1fr);
      height: 340px;
      max-height: 340px;
      min-height: 0;
      border: 1px solid var(--fc-bd-strong);
      border-radius: 14px;
      background: var(--fc-card);
      box-shadow: var(--fc-shadow);
      overflow: hidden;
    }
    .picker-panel[hidden] { display: none; }
    .picker-rail {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      padding: 8px 4px;
      background: var(--fc-subtle);
      border-right: 1px solid var(--fc-bd);
      min-height: 0;
      height: 100%;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
    }
    .rail-btn {
      position: relative;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--fc-muted);
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex: 0 0 auto;
    }
    .rail-btn:hover { background: var(--fc-hover); color: var(--fc-fg); }
    .rail-btn[aria-selected="true"] {
      background: var(--fc-accent-soft);
      color: var(--fc-accent);
      border-color: color-mix(in srgb, var(--fc-accent) 26%, transparent);
    }
    .rail-btn[aria-selected="true"]::before {
      content: '';
      position: absolute;
      left: -5px;
      top: 6px;
      bottom: 6px;
      width: 3px;
      border-radius: 0 3px 3px 0;
      background: var(--fc-accent);
    }
    .models-pane {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
    .models-toolbar {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px;
      border-bottom: 1px solid var(--fc-bd);
    }
    .models-search {
      flex: 1;
      min-width: 0;
      padding: 5px 8px;
      border-radius: 8px;
      border: 1px solid var(--fc-bd-strong);
      background: var(--fc-card);
      color: var(--fc-fg);
      font: inherit;
      font-size: 12px;
      outline: none;
    }
    .models-search:focus { border-color: var(--fc-accent); box-shadow: 0 0 0 2px var(--fc-accent-soft); }
    .icon-btn, .ghost-btn {
      flex: 0 0 auto;
      padding: 4px 7px;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: var(--fc-muted);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      line-height: 1.2;
    }
    .icon-btn:hover, .ghost-btn:hover { background: var(--fc-hover); color: var(--fc-fg); }
    .icon-btn[data-loading="true"] .spin-glyph {
      display: inline-block;
      animation: pt-spin 0.85s linear infinite;
    }
    @keyframes pt-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    @keyframes fc-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
    .test-all-btn {
      flex: 0 0 auto;
      padding: 4px 8px;
      border: 1px solid var(--fc-bd-strong);
      border-radius: 7px;
      background: var(--fc-subtle);
      color: var(--fc-fg);
      font: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      line-height: 1.25;
      transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
    }
    .test-all-btn:hover:not(:disabled) { background: var(--fc-hover); }
    .test-all-btn[data-running="true"] {
      border-color: color-mix(in srgb, var(--fc-err) 45%, transparent);
      background: color-mix(in srgb, var(--fc-err) 10%, transparent);
      color: var(--fc-err);
    }
    .test-all-btn[data-running="true"]:hover:not(:disabled) {
      background: color-mix(in srgb, var(--fc-err) 16%, transparent);
    }
    .model-opt-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex: 0 0 auto;
    }
    .lat-badge {
      font-size: 10.5px;
      font-weight: 500;
      line-height: 1;
      padding: 3px 6px;
      border-radius: 999px;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .lat-ok {
      color: var(--fc-ok);
      background: color-mix(in srgb, var(--fc-ok) 12%, transparent);
    }
    .lat-warn {
      color: var(--fc-warn);
      background: color-mix(in srgb, var(--fc-warn) 14%, transparent);
    }
    .lat-slow {
      color: var(--fc-err);
      background: color-mix(in srgb, var(--fc-err) 12%, transparent);
    }
    .lat-timeout {
      color: var(--fc-err);
      background: color-mix(in srgb, var(--fc-err) 14%, transparent);
    }
    .lat-err {
      color: var(--fc-err);
      background: color-mix(in srgb, var(--fc-err) 14%, transparent);
    }
    .lat-pending {
      color: var(--fc-muted);
      background: color-mix(in srgb, var(--fc-fg) 7%, transparent);
    }
    .lat-testing {
      color: var(--fc-accent);
      background: var(--fc-accent-soft);
      animation: fc-pulse 1.1s ease-in-out infinite;
    }
    .models-scroll {
      flex: 1 1 0;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .picker-rail::-webkit-scrollbar,
    .models-scroll::-webkit-scrollbar,
    .effort-list::-webkit-scrollbar {
      width: 6px;
    }
    .picker-rail::-webkit-scrollbar-track,
    .models-scroll::-webkit-scrollbar-track,
    .effort-list::-webkit-scrollbar-track {
      background: transparent;
    }
    .picker-rail::-webkit-scrollbar-thumb,
    .models-scroll::-webkit-scrollbar-thumb,
    .effort-list::-webkit-scrollbar-thumb {
      background: color-mix(in srgb, var(--fc-fg) 18%, transparent);
      border-radius: 999px;
    }
    .picker-rail::-webkit-scrollbar-thumb:hover,
    .models-scroll::-webkit-scrollbar-thumb:hover,
    .effort-list::-webkit-scrollbar-thumb:hover {
      background: color-mix(in srgb, var(--fc-fg) 30%, transparent);
    }
    .group-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 5px 8px 3px;
      font-size: 11px;
      color: var(--fc-muted);
      font-weight: 600;
      flex: 0 0 auto;
    }
    .group-head-right {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-weight: 500;
      font-size: 10.5px;
    }
    .model-opt {
      width: 100%;
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--fc-fg);
      font: inherit;
      font-size: 12px;
      text-align: left;
      cursor: pointer;
    }
    .model-opt:hover { background: var(--fc-hover); }
    .model-opt[aria-selected="true"] {
      background: var(--fc-hover);
      font-weight: 600;
    }
    .model-opt-main {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .model-opt-id {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11.5px;
    }
    .opt-check { flex: 0 0 auto; color: var(--fc-accent); font-size: 12px; font-weight: 700; }
    .custom-opt {
      border: 1px dashed var(--fc-bd-strong);
      margin-top: 4px;
      color: var(--fc-accent);
    }
    .picker-empty {
      padding: 16px 10px;
      text-align: center;
      color: var(--fc-muted);
      font-size: 12px;
    }
    .effort-pane {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      height: 100%;
      overflow: hidden;
      border-left: 1px solid var(--fc-bd);
      background: color-mix(in srgb, var(--fc-subtle) 55%, transparent);
    }
    .effort-head {
      flex: 0 0 auto;
      padding: 9px 10px 6px;
      border-bottom: 1px solid var(--fc-bd);
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .effort-title { font-size: 11.5px; font-weight: 600; color: var(--fc-fg); }
    .effort-sub {
      font-size: 10.5px;
      color: var(--fc-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .effort-list {
      flex: 1 1 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px;
      overflow-y: auto;
      overscroll-behavior: contain;
      scrollbar-width: thin;
    }
    .effort-opt {
      width: 100%;
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 6px 8px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: var(--fc-fg);
      font: inherit;
      font-size: 12px;
      text-align: left;
      cursor: pointer;
    }
    .effort-opt:hover { background: var(--fc-hover); }
    .effort-opt[aria-selected="true"] {
      background: var(--fc-hover);
      font-weight: 600;
    }
    @media (max-width: 440px) {
      .picker-panel {
        grid-template-columns: 40px minmax(0, 1fr);
        grid-template-rows: 260px auto;
        height: auto;
        max-height: none;
      }
      .effort-pane {
        grid-column: 1 / -1;
        height: auto;
        max-height: 160px;
        border-left: none;
        border-top: 1px solid var(--fc-bd);
      }
      .effort-list {
        flex-direction: row;
        flex-wrap: wrap;
        gap: 4px;
      }
      .effort-opt { width: auto; }
    }

    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .inline-row {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .inline-row input { flex: 1; min-width: 0; }
    details.adv {
      border: 1px solid var(--fc-bd);
      border-radius: 10px;
      padding: 8px 10px;
      background: color-mix(in srgb, var(--fc-subtle) 60%, transparent);
    }
    details.adv summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      color: var(--fc-muted);
      user-select: none;
      list-style: none;
    }
    details.adv summary::-webkit-details-marker { display: none; }
    details.adv summary::before { content: '▸ '; font-size: 11px; }
    details.adv[open] summary::before { content: '▾ '; }
    .adv-body {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    .actions { display: flex; gap: 8px; flex-wrap: wrap; }
    button.btn {
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--fc-bd-strong);
      background: var(--fc-card);
      color: var(--fc-fg);
      font: inherit;
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
    }
    button.btn:hover:not(:disabled) { background: var(--fc-hover); }
    button.btn.primary {
      background: var(--fc-accent);
      border-color: var(--fc-accent);
      color: #fff;
    }
    button.btn.primary:hover:not(:disabled) {
      filter: brightness(1.06);
      background: var(--fc-accent);
    }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .msg { font-size: 12px; min-height: 18px; color: var(--fc-muted); }
    .msg.ok { color: var(--fc-ok); }
    .msg.err { color: var(--fc-err); }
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
      const PROTO_LABELS = {
        auto: '自动',
        openai: 'OpenAI',
        'openai-responses': 'Responses',
        anthropic: 'Anthropic',
        gemini: 'Gemini'
      };
      const EFFORT_LABELS = {
        '': '自动',
        none: '关闭',
        minimal: '极低',
        low: 'Low',
        medium: 'Medium',
        high: 'High',
        xhigh: '极高',
        max: 'Max',
        ultra: 'Ultra'
      };
      const DEFAULT_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'];
      const TIMEOUT_PRESETS = [
        { value: '15000', label: '15 秒' },
        { value: '30000', label: '30 秒' },
        { value: '45000', label: '45 秒（推荐）' },
        { value: '60000', label: '60 秒' },
        { value: '120000', label: '120 秒（与 Powertools 一致）' }
      ];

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
          else if (k === 'checked' || k === 'disabled' || k === 'open' || k === 'hidden') node[k] = Boolean(v);
          else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
          else if (v !== undefined && v !== null) node.setAttribute(k, String(v));
        }
        for (const c of children) {
          if (typeof c === 'string') node.appendChild(document.createTextNode(c));
          else if (c) node.appendChild(c);
        }
        return node;
      };
      const clearNode = node => {
        while (node.firstChild) node.removeChild(node.firstChild);
      };
      const protoLabel = p => PROTO_LABELS[p] || p || 'OpenAI';
      const effortLabel = e => EFFORT_LABELS[e] || e || '自动';
      const isLoopbackUrl = raw => {
        try {
          const u = new URL(String(raw || '').trim());
          return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
        } catch {
          return false;
        }
      };
      const normalizeUrlKey = raw => String(raw || '').trim().replace(/\\/+$/, '').toLowerCase();
      const makeMonogram = name => {
        const clean = String(name || '').trim();
        if (!clean) return 'AI';
        const letters = clean.replace(/[^A-Za-z0-9]/g, '');
        if (letters.length >= 2) return letters.slice(0, 2).toUpperCase();
        return clean.slice(0, 2).toUpperCase();
      };

      const state = {
        config: null,
        providers: [],          // Powertools provider metadata
        liveByKey: new Map(),   // baseUrlKey -> { loading, error, ok, protocol, models: [{id, displayName, protocol, reasoningLevels}] }
        latencyByKey: new Map(),// baseUrl::modelId -> { status, latencyMs?, code?, error? }
        batchRunning: false,
        batchSeq: 0,
        batchAbort: null,
        batchDone: 0,
        batchTotal: 0,
        activeRail: 'all',      // 'all' | 'custom' | provider.id
        pickerOpen: false,
        search: '',
        selectedModel: '',
        selectedProtocol: 'openai',
        selectedBaseUrl: BASE_URLS.openai,
        selectedReasoningEffort: '',
        fetchingActive: false
      };

      const app = document.getElementById('app');
      const statusBadge = el('span', { className: 'badge', textContent: '检测中...' });
      const statusHint = el('p', { className: 'hint', textContent: '' });

      const makeSwitch = (checked = false) => {
        const input = el('input', { type: 'checkbox', checked });
        const track = el('span', { className: 'switch-track' });
        const wrap = el('label', { className: 'switch' }, [input, track]);
        return { wrap, input };
      };
      const enabledSw = makeSwitch(true);
      const syncPtSw = makeSwitch(false);
      const syncPtHint = el('p', { className: 'hint', textContent: '' });

      const triggerNameEl = el('span', { className: 'trigger-name', textContent: '选择模型…' });
      const triggerProtoTag = el('span', { className: 'pill-tag', textContent: 'OpenAI' });
      const triggerEffortTag = el('span', { className: 'pill-tag muted', hidden: true });
      const triggerBtn = el('button', {
        type: 'button',
        className: 'model-trigger',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false'
      }, [
        el('span', { className: 'trigger-main' }, [triggerNameEl, triggerProtoTag, triggerEffortTag]),
        el('span', { className: 'trigger-chevron', textContent: '▾' })
      ]);

      const searchInput = el('input', {
        type: 'text',
        className: 'models-search',
        placeholder: '搜索模型...'
      });
      const testAllBtn = el('button', {
        type: 'button',
        className: 'test-all-btn',
        title: '一键测试当前列表中所有模型的响应延迟',
        'aria-label': '一键测试延迟',
        textContent: '测延迟'
      });
      const refreshGlyph = el('span', { className: 'spin-glyph', textContent: '↻' });
      const refreshBtn = el('button', {
        type: 'button',
        className: 'icon-btn',
        title: '从接口自动拉取模型列表与协议',
        'aria-label': '刷新模型列表'
      }, [refreshGlyph]);
      const clearSearchBtn = el('button', {
        type: 'button',
        className: 'ghost-btn',
        textContent: '清空'
      });

      const railEl = el('div', { className: 'picker-rail', role: 'tablist', 'aria-label': '供应商' });
      const modelsScrollEl = el('div', { className: 'models-scroll', role: 'listbox', 'aria-label': '模型列表' });
      const effortSubEl = el('span', { className: 'effort-sub', textContent: '' });
      const effortListEl = el('div', { className: 'effort-list', role: 'listbox', 'aria-label': '思考级别' });
      const pickerPanel = el('div', { className: 'picker-panel', role: 'dialog', 'aria-label': '选择模型与思考级别', hidden: true }, [
        railEl,
        el('div', { className: 'models-pane' }, [
          el('div', { className: 'models-toolbar' }, [searchInput, testAllBtn, refreshBtn, clearSearchBtn]),
          modelsScrollEl
        ]),
        el('div', { className: 'effort-pane' }, [
          el('div', { className: 'effort-head' }, [
            el('span', { className: 'effort-title', textContent: '思考级别' }),
            effortSubEl
          ]),
          effortListEl
        ])
      ]);
      const pickerAnchor = el('div', { className: 'picker-anchor' }, [
        el('div', { className: 'setting-row' }, [
          el('div', { className: 'setting-meta' }, [
            el('span', { className: 'setting-title', textContent: '追问模型' }),
            el('span', { className: 'hint', textContent: '自动拉取模型列表、原生协议与思考级别' })
          ]),
          triggerBtn
        ]),
        pickerPanel
      ]);

      const protocolSel = el('select', {}, [
        el('option', { value: 'auto', textContent: 'auto（自动识别）' }),
        ...PROTOCOLS.map(p => el('option', { value: p, textContent: p + ' (' + protoLabel(p) + ')' }))
      ]);
      const baseUrlInput = el('input', { type: 'text', placeholder: 'http://127.0.0.1:3425/v1 或 https://api.openai.com/v1' });
      const fetchListBtn = el('button', { type: 'button', className: 'btn', textContent: '拉取列表' });
      const apiKeyInput = el('input', { type: 'password', placeholder: '留空则保持已保存的密钥不变' });
      const apiKeyEnvInput = el('input', { type: 'text', placeholder: '可选环境变量名，例如 OPENAI_API_KEY' });

      const triggerSel = el('select', {}, [
        el('option', { value: TRIGGER_MODES[0], textContent: '回复完成后生成 + 手动刷新（推荐）' }),
        el('option', { value: TRIGGER_MODES[1], textContent: '切入历史对话停留 0.35 秒也生成' })
      ]);
      const langSel = el('select', {}, [
        el('option', { value: LANGUAGES[0], textContent: '自动（跟随对话语言）' }),
        el('option', { value: LANGUAGES[1], textContent: '简体中文 (zh-CN)' }),
        el('option', { value: LANGUAGES[2], textContent: 'English (en)' })
      ]);
      const timeoutSel = el('select', {}, TIMEOUT_PRESETS.map(p => el('option', { value: p.value, textContent: p.label })));
      const advDetails = el('details', { className: 'adv' }, [
        el('summary', { textContent: '连接与高级设置（接口地址 / 协议 / API Key）' }),
        el('div', { className: 'adv-body' }, [
          el('label', {}, ['接口协议（切换地址后可自动识别）', protocolSel]),
          el('label', {}, [
            '接口地址（Base URL）',
            el('div', { className: 'inline-row' }, [baseUrlInput, fetchListBtn])
          ]),
          el('label', {}, ['API Key（以 0600 权限独立保存在本插件目录）', apiKeyInput]),
          el('label', {}, ['或从系统环境变量读取 API Key', apiKeyEnvInput])
        ])
      ]);

      const msgEl = el('div', { className: 'msg' });
      const setMsg = (text, kind = '') => {
        msgEl.textContent = text;
        msgEl.className = kind ? 'msg ' + kind : 'msg';
      };

      const ensureTimeoutOption = ms => {
        const val = String(ms || 45000);
        const exists = [...timeoutSel.options].some(opt => opt.value === val);
        if (!exists) {
          timeoutSel.appendChild(el('option', { value: val, textContent: Math.round(Number(val) / 1000) + ' 秒（自定义）' }));
        }
        timeoutSel.value = val;
      };

      const getMatchedProviderForBase = rawUrl => {
        const key = normalizeUrlKey(rawUrl);
        return state.providers.find(p => normalizeUrlKey(p.baseUrl) === key) || null;
      };

      const getEntriesForGroup = (group) => {
        const live = state.liveByKey.get(normalizeUrlKey(group.baseUrl));
        if (live && live.ok && Array.isArray(live.models) && live.models.length > 0) {
          return {
            protocol: live.protocol || group.protocol || 'openai',
            live,
            models: live.models
          };
        }
        const fallbackModels = (Array.isArray(group.models) ? group.models : []).map(m => ({
          id: typeof m === 'string' ? m : String(m?.id || ''),
          displayName: typeof m === 'string' ? m : String(m?.displayName || m?.id || ''),
          protocol: group.protocol || 'openai',
          reasoningLevels: []
        })).filter(m => m.id);
        return {
          protocol: (live && live.ok && live.protocol) || group.protocol || 'openai',
          live,
          models: fallbackModels
        };
      };

      const findActiveModelMeta = () => {
        const activeKey = normalizeUrlKey(state.selectedBaseUrl);
        const live = state.liveByKey.get(activeKey);
        if (live && Array.isArray(live.models)) {
          const hit = live.models.find(m => m.id === state.selectedModel);
          if (hit) return hit;
        }
        for (const entry of state.liveByKey.values()) {
          if (entry && Array.isArray(entry.models)) {
            const hit = entry.models.find(m => m.id === state.selectedModel);
            if (hit) return hit;
          }
        }
        return null;
      };

      const syncTrigger = () => {
        triggerNameEl.textContent = state.selectedModel || '选择模型…';
        triggerProtoTag.textContent = protoLabel(state.selectedProtocol);
        const eff = state.selectedReasoningEffort || '';
        if (eff) {
          triggerEffortTag.textContent = effortLabel(eff);
          triggerEffortTag.hidden = false;
        } else {
          triggerEffortTag.hidden = true;
        }
        triggerBtn.setAttribute('aria-expanded', state.pickerOpen ? 'true' : 'false');
        pickerPanel.hidden = !state.pickerOpen;
      };

      const getRailGroups = () => {
        const groups = state.providers.map(p => ({
          id: p.id,
          name: p.name || p.id,
          monogram: makeMonogram(p.name || p.id),
          protocol: p.protocol || 'openai',
          baseUrl: p.baseUrl,
          models: Array.isArray(p.models) ? p.models : [],
          isCustom: false
        }));
        const curUrl = (baseUrlInput.value.trim() || state.selectedBaseUrl || '').trim();
        if (curUrl && !groups.some(g => normalizeUrlKey(g.baseUrl) === normalizeUrlKey(curUrl))) {
          groups.push({
            id: 'custom',
            name: '自定义接口',
            monogram: 'AI',
            protocol: protocolSel.value === 'auto' ? state.selectedProtocol : protocolSel.value,
            baseUrl: curUrl,
            models: [],
            isCustom: true
          });
        }
        return groups;
      };

      const renderRail = groups => {
        clearNode(railEl);
        const allBtn = el('button', {
          type: 'button',
          className: 'rail-btn',
          role: 'tab',
          title: '全部供应商',
          'aria-selected': state.activeRail === 'all' ? 'true' : 'false',
          textContent: '✦',
          onClick: () => {
            state.activeRail = 'all';
            renderPicker();
          }
        });
        railEl.appendChild(allBtn);

        for (const g of groups) {
          const btn = el('button', {
            type: 'button',
            className: 'rail-btn',
            role: 'tab',
            title: g.name + ' (' + g.baseUrl + ')',
            'aria-selected': state.activeRail === g.id ? 'true' : 'false',
            textContent: g.monogram,
            onClick: () => {
              state.activeRail = g.id;
              renderPicker();
              const live = state.liveByKey.get(normalizeUrlKey(g.baseUrl));
              if (!live && (isLoopbackUrl(g.baseUrl) || apiKeyInput.value.trim() || state.config?.hasApiKey)) {
                void fetchModelsForEndpoint({
                  baseUrl: g.baseUrl,
                  protocol: 'auto',
                  silent: true
                });
              }
            }
          });
          railEl.appendChild(btn);
        }
      };

      const selectModel = (modelItem, group) => {
        state.selectedModel = modelItem.id;
        if (group && group.baseUrl) {
          state.selectedBaseUrl = group.baseUrl;
          baseUrlInput.value = group.baseUrl;
        }
        const nextProto = modelItem.protocol || (group && group.protocol) || state.selectedProtocol || 'openai';
        state.selectedProtocol = nextProto;
        protocolSel.value = nextProto;

        if (Array.isArray(modelItem.reasoningLevels) && modelItem.reasoningLevels.length > 0) {
          if (state.selectedReasoningEffort && !modelItem.reasoningLevels.includes(state.selectedReasoningEffort)) {
            state.selectedReasoningEffort = '';
          }
        }
        syncTrigger();
        renderPicker();
      };

      const renderEffortPane = () => {
        clearNode(effortListEl);
        effortSubEl.textContent = state.selectedModel || '未选模型';
        const meta = findActiveModelMeta();
        const levels = meta && Array.isArray(meta.reasoningLevels) && meta.reasoningLevels.length > 0
          ? meta.reasoningLevels
          : DEFAULT_EFFORT_LEVELS;
        const options = [''].concat(levels);
        for (const lvl of options) {
          const selected = (state.selectedReasoningEffort || '') === lvl;
          const btn = el('button', {
            type: 'button',
            className: 'effort-opt',
            role: 'option',
            'aria-selected': selected ? 'true' : 'false',
            onClick: () => {
              state.selectedReasoningEffort = lvl;
              syncTrigger();
              renderEffortPane();
            }
          }, [
            el('span', { textContent: effortLabel(lvl) }),
            selected ? el('span', { className: 'opt-check', textContent: '✓' }) : null
          ]);
          effortListEl.appendChild(btn);
        }
      };

      const latencyKey = (baseUrl, modelId) => normalizeUrlKey(baseUrl) + '::' + String(modelId || '');
      const formatLatency = ms => {
        const n = Number(ms);
        if (!Number.isFinite(n) || n < 0) return '-';
        if (n < 1000) return Math.round(n) + ' ms';
        return (n / 1000).toFixed(1) + ' s';
      };
      const createLatencyBadge = entry => {
        if (!entry || !entry.status) return null;
        if (entry.status === 'queued') {
          return el('span', { className: 'lat-badge lat-pending', textContent: '排队中', title: '等待测试' });
        }
        if (entry.status === 'testing') {
          return el('span', { className: 'lat-badge lat-testing', textContent: '测速中…', title: '正在测试响应延迟' });
        }
        if (entry.status === 'ok') {
          const ms = Number(entry.latencyMs) || 0;
          const cls = ms < 2000 ? 'lat-ok' : (ms < 6000 ? 'lat-warn' : 'lat-slow');
          return el('span', {
            className: 'lat-badge ' + cls,
            textContent: formatLatency(ms),
            title: '响应成功：' + Math.round(ms) + ' ms'
          });
        }
        if (entry.status === 'timeout') {
          return el('span', {
            className: 'lat-badge lat-timeout',
            textContent: '超时',
            title: '请求超时（' + formatLatency(entry.latencyMs || 15000) + '）：' + (entry.error || 'Request timed out')
          });
        }
        const httpMatch = /^http-(\\d+)$/.exec(String(entry.code || ''));
        const label = httpMatch ? ('HTTP ' + httpMatch[1]) : '失败';
        return el('span', {
          className: 'lat-badge lat-err',
          textContent: label,
          title: '测试失败：' + (entry.error || entry.code || '未知错误')
        });
      };
      const syncTestAllButton = () => {
        if (state.batchRunning) {
          testAllBtn.textContent = '停止 ' + state.batchDone + '/' + state.batchTotal;
          testAllBtn.setAttribute('data-running', 'true');
          testAllBtn.title = '点击停止批量延迟测试';
        } else {
          testAllBtn.textContent = '测延迟';
          testAllBtn.removeAttribute('data-running');
          testAllBtn.title = '一键测试当前列表中所有模型的响应延迟';
        }
      };
      const getVisibleModelTargets = groups => {
        const q = state.search.trim().toLowerCase();
        const visibleGroups = state.activeRail === 'all'
          ? groups
          : groups.filter(g => g.id === state.activeRail);
        const targets = [];
        for (const g of visibleGroups) {
          const info = getEntriesForGroup(g);
          const filtered = q
            ? info.models.filter(m =>
                m.id.toLowerCase().includes(q) ||
                (m.displayName && m.displayName.toLowerCase().includes(q)) ||
                (m.protocol && protoLabel(m.protocol).toLowerCase().includes(q))
              )
            : info.models;
          for (const m of filtered) {
            targets.push({
              group: g,
              model: m,
              effectiveProtocol: m.protocol || info.protocol || 'openai'
            });
          }
        }
        return targets;
      };

      const renderModelsList = groups => {
        const prevScrollTop = modelsScrollEl.scrollTop;
        clearNode(modelsScrollEl);
        const q = state.search.trim().toLowerCase();
        const visibleGroups = state.activeRail === 'all'
          ? groups
          : groups.filter(g => g.id === state.activeRail);

        let renderedCount = 0;
        let exactMatch = false;

        for (const g of visibleGroups) {
          const info = getEntriesForGroup(g);
          const filtered = q
            ? info.models.filter(m =>
                m.id.toLowerCase().includes(q) ||
                (m.displayName && m.displayName.toLowerCase().includes(q)) ||
                (m.protocol && protoLabel(m.protocol).toLowerCase().includes(q))
              )
            : info.models;

          if (filtered.some(m => m.id.toLowerCase() === q)) exactMatch = true;
          if (q && filtered.length === 0) continue;

          const rightStatus = info.live?.loading
            ? '拉取中...'
            : (info.live && !info.live.ok ? '拉取失败' : protoLabel(info.protocol));
          modelsScrollEl.appendChild(el('div', { className: 'group-head' }, [
            el('span', { textContent: g.name }),
            el('span', { className: 'group-head-right', textContent: rightStatus })
          ]));

          if (!filtered.length) {
            const emptyMsg = info.live?.loading
              ? '正在从接口拉取模型列表…'
              : (info.live?.error ? info.live.error : '暂无模型，点击 ↻ 从接口拉取');
            modelsScrollEl.appendChild(el('div', { className: 'picker-empty', textContent: emptyMsg }));
            continue;
          }

          for (const m of filtered) {
            renderedCount++;
            const selected = m.id === state.selectedModel && normalizeUrlKey(g.baseUrl) === normalizeUrlKey(state.selectedBaseUrl);
            const showProtoTag = m.protocol && m.protocol !== info.protocol;
            const latEntry = state.latencyByKey.get(latencyKey(g.baseUrl, m.id));
            const latBadge = createLatencyBadge(latEntry);
            const optBtn = el('button', {
              type: 'button',
              className: 'model-opt',
              role: 'option',
              title: m.id + (m.displayName && m.displayName !== m.id ? ' · ' + m.displayName : '') + ' [' + protoLabel(m.protocol || info.protocol) + ']',
              'aria-selected': selected ? 'true' : 'false',
              onClick: () => selectModel(m, g)
            }, [
              el('span', { className: 'model-opt-main' }, [
                el('span', { className: 'model-opt-id', textContent: m.id }),
                showProtoTag ? el('span', { className: 'pill-tag muted', textContent: protoLabel(m.protocol) }) : null
              ]),
              el('span', { className: 'model-opt-right' }, [
                latBadge,
                selected ? el('span', { className: 'opt-check', textContent: '✓' }) : null
              ])
            ]);
            modelsScrollEl.appendChild(optBtn);
          }
        }

        if (renderedCount === 0 && !visibleGroups.length) {
          modelsScrollEl.appendChild(el('div', { className: 'picker-empty', textContent: '请先在下方填写接口地址并拉取列表。' }));
        } else if (q && renderedCount === 0) {
          modelsScrollEl.appendChild(el('div', { className: 'picker-empty', textContent: '未找到匹配 "' + state.search.trim() + '" 的模型' }));
        }

        if (q && !exactMatch) {
          const customId = state.search.trim();
          const fallbackGroup = visibleGroups[0] || {
            baseUrl: baseUrlInput.value.trim() || state.selectedBaseUrl,
            protocol: protocolSel.value === 'auto' ? state.selectedProtocol : protocolSel.value
          };
          modelsScrollEl.appendChild(el('button', {
            type: 'button',
            className: 'model-opt custom-opt',
            onClick: () => {
              selectModel({ id: customId, displayName: customId, protocol: fallbackGroup.protocol, reasoningLevels: [] }, fallbackGroup);
              state.search = '';
              searchInput.value = '';
            }
          }, [
            el('span', { className: 'model-opt-main' }, [
              el('span', { textContent: '+ 使用自定义模型 "' + customId + '"' })
            ])
          ]));
        }
        modelsScrollEl.scrollTop = prevScrollTop;
      };

      const renderPicker = () => {
        const groups = getRailGroups();
        if (state.activeRail !== 'all' && !groups.some(g => g.id === state.activeRail)) {
          state.activeRail = 'all';
        }
        renderRail(groups);
        renderModelsList(groups);
        renderEffortPane();
        refreshBtn.setAttribute('data-loading', state.fetchingActive ? 'true' : 'false');
        syncTestAllButton();
      };

      const stopBatchLatencyTest = ({ silent = false } = {}) => {
        const done = state.batchDone;
        const total = state.batchTotal;
        state.batchSeq++;
        if (state.batchAbort) {
          try { state.batchAbort.abort(); } catch {}
          state.batchAbort = null;
        }
        state.batchRunning = false;
        for (const [k, v] of [...state.latencyByKey.entries()]) {
          if (v && (v.status === 'queued' || v.status === 'testing')) {
            state.latencyByKey.delete(k);
          }
        }
        syncTestAllButton();
        renderModelsList(getRailGroups());
        if (!silent) {
          setMsg('已停止延迟测试（已完成 ' + done + '/' + total + '）。');
        }
      };

      const runBatchLatencyTest = async () => {
        if (state.batchRunning) {
          stopBatchLatencyTest();
          return;
        }
        const targets = getVisibleModelTargets(getRailGroups());
        if (!targets.length) {
          setMsg('当前列表暂无可测速的模型。', 'err');
          return;
        }

        const seq = ++state.batchSeq;
        const ac = new AbortController();
        state.batchAbort = ac;
        state.batchRunning = true;
        state.batchDone = 0;
        state.batchTotal = targets.length;

        for (const t of targets) {
          state.latencyByKey.set(latencyKey(t.group.baseUrl, t.model.id), { status: 'queued' });
        }
        syncTestAllButton();
        renderModelsList(getRailGroups());
        setMsg('正在批量测试延迟（0/' + targets.length + '）...');

        let cursor = 0;
        let okCount = 0;
        let timeoutCount = 0;
        let errCount = 0;
        const CONCURRENCY = 2;

        const worker = async () => {
          while (seq === state.batchSeq && !ac.signal.aborted) {
            const idx = cursor++;
            if (idx >= targets.length) break;
            const t = targets[idx];
            const k = latencyKey(t.group.baseUrl, t.model.id);
            state.latencyByKey.set(k, { status: 'testing' });
            renderModelsList(getRailGroups());

            const effort = (Array.isArray(t.model.reasoningLevels) && state.selectedReasoningEffort && t.model.reasoningLevels.includes(state.selectedReasoningEffort))
              ? state.selectedReasoningEffort
              : '';
            const payload = {
              protocol: t.effectiveProtocol,
              baseUrl: t.group.baseUrl,
              model: t.model.id,
              reasoningEffort: effort,
              timeoutMs: 15000
            };
            if (apiKeyInput.value.trim()) payload.apiKey = apiKeyInput.value.trim();
            if (apiKeyEnvInput.value.trim()) payload.apiKeyEnv = apiKeyEnvInput.value.trim();

            try {
              const res = await fetch('/api/test', {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify(payload),
                signal: ac.signal
              });
              const data = await res.json().catch(() => ({}));
              if (seq !== state.batchSeq || ac.signal.aborted) break;
              if (res.ok && data.ok) {
                okCount++;
                state.latencyByKey.set(k, { status: 'ok', latencyMs: Number(data.latencyMs) || 0 });
              } else if (data.code === 'timeout') {
                timeoutCount++;
                state.latencyByKey.set(k, {
                  status: 'timeout',
                  latencyMs: Number(data.latencyMs) || 15000,
                  code: 'timeout',
                  error: data.error || 'Request timed out'
                });
              } else {
                errCount++;
                state.latencyByKey.set(k, {
                  status: 'error',
                  code: data.code || ('http-' + res.status),
                  error: data.error || ('HTTP ' + res.status)
                });
              }
            } catch (err) {
              if (seq !== state.batchSeq || ac.signal.aborted || err?.name === 'AbortError') break;
              errCount++;
              state.latencyByKey.set(k, {
                status: 'error',
                code: 'network-error',
                error: err?.message || '网络错误'
              });
            }

            if (seq === state.batchSeq && !ac.signal.aborted) {
              state.batchDone++;
              syncTestAllButton();
              setMsg('正在批量测试延迟（' + state.batchDone + '/' + state.batchTotal + '）...');
              renderModelsList(getRailGroups());
            }
          }
        };

        const workers = [];
        for (let i = 0; i < Math.min(CONCURRENCY, targets.length); i++) {
          workers.push(worker());
        }
        await Promise.all(workers);

        if (seq !== state.batchSeq) return;
        state.batchRunning = false;
        state.batchAbort = null;
        syncTestAllButton();
        const kind = (okCount > 0 && timeoutCount + errCount === 0)
          ? 'ok'
          : (okCount === 0 ? 'err' : '');
        setMsg('延迟测试完成：' + okCount + ' 成功，' + timeoutCount + ' 超时，' + errCount + ' 失败。', kind);
      };

      const fetchModelsForEndpoint = async ({ baseUrl, protocol = 'auto', openOnSuccess = false, silent = false } = {}) => {
        const cleanBase = String(baseUrl || baseUrlInput.value || state.selectedBaseUrl || '').trim();
        if (!cleanBase) {
          if (!silent) setMsg('请先填写接口地址（Base URL）。', 'err');
          return null;
        }
        const key = normalizeUrlKey(cleanBase);
        const prev = state.liveByKey.get(key);
        state.liveByKey.set(key, {
          loading: true,
          ok: prev?.ok || false,
          error: '',
          protocol: prev?.protocol || (protocol === 'auto' ? state.selectedProtocol : protocol),
          models: prev?.models || []
        });
        state.fetchingActive = true;
        renderPicker();
        if (!silent) setMsg('正在拉取模型列表并识别协议...');

        try {
          const payload = {
            protocol: protocol || 'auto',
            baseUrl: cleanBase
          };
          if (apiKeyInput.value.trim()) payload.apiKey = apiKeyInput.value.trim();
          if (apiKeyEnvInput.value.trim()) payload.apiKeyEnv = apiKeyEnvInput.value.trim();

          const res = await fetch('/api/models', { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            state.liveByKey.set(key, {
              loading: false,
              ok: false,
              error: data.error || '拉取失败',
              protocol: prev?.protocol || 'openai',
              models: prev?.models || []
            });
            if (!silent) setMsg(data.error || '拉取模型列表失败', 'err');
            return null;
          }

          const models = Array.isArray(data.models) ? data.models : [];
          const detectedProto = data.protocol || 'openai';
          state.liveByKey.set(key, {
            loading: false,
            ok: true,
            error: '',
            protocol: detectedProto,
            models
          });

          if (normalizeUrlKey(cleanBase) === normalizeUrlKey(state.selectedBaseUrl)) {
            const matched = models.find(m => m.id === state.selectedModel);
            const nextProto = matched?.protocol || detectedProto;
            state.selectedProtocol = nextProto;
            if (protocolSel.value !== nextProto) protocolSel.value = nextProto;
            if (data.baseUrl) {
              state.selectedBaseUrl = data.baseUrl;
              baseUrlInput.value = data.baseUrl;
            }
          }

          if (openOnSuccess) {
            state.pickerOpen = true;
            const matchedProv = getMatchedProviderForBase(cleanBase);
            state.activeRail = matchedProv ? matchedProv.id : 'custom';
          }
          if (!silent) {
            setMsg('已拉取 ' + models.length + ' 个模型（识别协议：' + protoLabel(detectedProto) + '，耗时 ' + (data.latencyMs || 0) + ' ms）。', 'ok');
          }
          syncTrigger();
          return data;
        } catch (err) {
          state.liveByKey.set(key, {
            loading: false,
            ok: false,
            error: err.message || '网络错误',
            protocol: prev?.protocol || 'openai',
            models: prev?.models || []
          });
          if (!silent) setMsg(err.message || '拉取模型列表失败', 'err');
          return null;
        } finally {
          state.fetchingActive = false;
          renderPicker();
        }
      };

      const setPickerOpen = next => {
        state.pickerOpen = Boolean(next);
        syncTrigger();
        if (state.pickerOpen) {
          renderPicker();
          setTimeout(() => { try { searchInput.focus(); } catch {} }, 0);
        }
      };

      triggerBtn.addEventListener('click', () => setPickerOpen(!state.pickerOpen));
      testAllBtn.addEventListener('click', () => {
        void runBatchLatencyTest();
      });
      searchInput.addEventListener('input', () => {
        state.search = searchInput.value;
        renderModelsList(getRailGroups());
      });
      refreshBtn.addEventListener('click', () => {
        const groups = getRailGroups();
        const activeGroup = state.activeRail !== 'all' ? groups.find(g => g.id === state.activeRail) : null;
        const targetUrl = activeGroup ? activeGroup.baseUrl : (baseUrlInput.value.trim() || state.selectedBaseUrl);
        void fetchModelsForEndpoint({ baseUrl: targetUrl, protocol: 'auto', silent: false });
      });
      clearSearchBtn.addEventListener('click', () => {
        if (searchInput.value.trim()) {
          searchInput.value = '';
          state.search = '';
          renderModelsList(getRailGroups());
          searchInput.focus();
        } else {
          state.selectedModel = '';
          state.selectedReasoningEffort = '';
          syncTrigger();
          renderPicker();
        }
      });
      fetchListBtn.addEventListener('click', () => {
        state.selectedBaseUrl = baseUrlInput.value.trim() || state.selectedBaseUrl;
        void fetchModelsForEndpoint({
          baseUrl: state.selectedBaseUrl,
          protocol: protocolSel.value || 'auto',
          openOnSuccess: true,
          silent: false
        });
      });
      protocolSel.addEventListener('change', () => {
        const val = protocolSel.value;
        if (val !== 'auto') {
          state.selectedProtocol = val;
          if (!baseUrlInput.value.trim()) {
            baseUrlInput.value = BASE_URLS[val] || '';
            state.selectedBaseUrl = baseUrlInput.value;
          }
          syncTrigger();
        }
      });
      baseUrlInput.addEventListener('change', () => {
        state.selectedBaseUrl = baseUrlInput.value.trim();
        renderPicker();
      });

      document.addEventListener('keydown', ev => {
        if (ev.key === 'Escape' && state.pickerOpen) {
          ev.preventDefault();
          setPickerOpen(false);
          try { triggerBtn.focus(); } catch {}
        }
      });
      document.addEventListener('mousedown', ev => {
        if (!state.pickerOpen) return;
        if (!pickerAnchor.contains(ev.target)) {
          setPickerOpen(false);
        }
      });

      const saveBtn = el('button', {
        type: 'button',
        className: 'btn primary',
        textContent: '保存设置',
        onClick: async () => {
          saveBtn.disabled = true;
          setMsg('正在保存...');
          try {
            const nextBase = baseUrlInput.value.trim() || state.selectedBaseUrl;
            const nextProto = protocolSel.value === 'auto' ? (state.selectedProtocol || 'openai') : protocolSel.value;
            const patch = {
              enabled: enabledSw.input.checked,
              syncPowertoolsPredictModel: syncPtSw.input.checked,
              protocol: nextProto,
              baseUrl: nextBase,
              model: state.selectedModel.trim(),
              reasoningEffort: state.selectedReasoningEffort || '',
              apiKeyEnv: apiKeyEnvInput.value.trim(),
              triggerMode: triggerSel.value,
              language: langSel.value,
              timeoutMs: Number(timeoutSel.value) || 45000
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
        type: 'button',
        className: 'btn',
        textContent: '测试连接',
        onClick: async () => {
          testBtn.disabled = true;
          setMsg('正在测试连接...');
          try {
            const nextBase = baseUrlInput.value.trim() || state.selectedBaseUrl;
            const nextProto = protocolSel.value === 'auto' ? (state.selectedProtocol || 'openai') : protocolSel.value;
            const payload = {
              protocol: nextProto,
              baseUrl: nextBase,
              model: state.selectedModel.trim(),
              reasoningEffort: state.selectedReasoningEffort || '',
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
        type: 'button',
        className: 'btn',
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
        state.config = cfg;
        enabledSw.input.checked = cfg.enabled !== false;
        syncPtSw.input.checked = Boolean(cfg.syncPowertoolsPredictModel);
        if (cfg.syncedFromPowertools) {
          syncPtHint.textContent = '已跟随 Powertools 意图预测模型：' + cfg.model + (cfg.reasoningEffort ? ' (' + effortLabel(cfg.reasoningEffort) + ')' : '') + (cfg.syncedProviderName ? ' / ' + cfg.syncedProviderName : '');
        } else if (cfg.syncPowertoolsPredictModel) {
          syncPtHint.textContent = '已开启跟随，但未在 Powertools 中检测到可用意图预测模型，回退使用当前选择。';
        } else {
          syncPtHint.textContent = '开启后将实时只读跟随 Powertools「意图预测模型」与接口地址（不读取钥匙串密钥）。';
        }
        state.selectedProtocol = cfg.protocol || 'openai';
        state.selectedBaseUrl = cfg.baseUrl || BASE_URLS[state.selectedProtocol] || BASE_URLS.openai;
        state.selectedModel = cfg.model || '';
        state.selectedReasoningEffort = cfg.reasoningEffort || '';
        protocolSel.value = state.selectedProtocol;
        baseUrlInput.value = state.selectedBaseUrl;
        apiKeyEnvInput.value = cfg.apiKeyEnv || '';
        apiKeyInput.placeholder = cfg.hasApiKey
          ? ('已配置（' + (cfg.apiKeyHint || cfg.apiKeySource) + '）- 留空保持不变')
          : '本地免密接口可留空，远程接口请输入 API Key';
        triggerSel.value = cfg.triggerMode || 'on-reply-complete';
        langSel.value = cfg.language || 'auto';
        ensureTimeoutOption(cfg.timeoutMs || 45000);
        syncTrigger();
        renderPicker();
      }

      app.appendChild(el('div', { className: 'card' }, [
        el('h1', {}, ['追问建议卡片 v' + VERSION, statusBadge]),
        statusHint,
        el('div', { className: 'divider' }),
        el('div', { className: 'setting-row' }, [
          el('span', { className: 'setting-title', textContent: '启用回复下方追问建议卡片' }),
          enabledSw.wrap
        ]),
        el('div', { className: 'setting-row' }, [
          el('div', { className: 'setting-meta' }, [
            el('span', { className: 'setting-title', textContent: '自动跟随 Powertools 意图预测模型' }),
            syncPtHint
          ]),
          syncPtSw.wrap
        ])
      ]));

      app.appendChild(el('div', { className: 'card' }, [
        pickerAnchor,
        el('div', { className: 'divider' }),
        el('div', { className: 'grid-2' }, [
          el('label', {}, ['触发时机', triggerSel]),
          el('label', {}, ['建议卡片语言', langSel])
        ]),
        el('label', {}, ['请求超时（与 Powertools 并发排队时建议 45~120 秒）', timeoutSel]),
        advDetails,
        el('div', { className: 'actions' }, [saveBtn, testBtn, clearKeyBtn]),
        msgEl
      ]));

      async function loadState() {
        try {
          const res = await fetch('/api/status', { headers: headers() });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || '加载状态失败');
          state.providers = Array.isArray(data.powertoolsProviders) ? data.powertoolsProviders : [];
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
          // Open advanced connection panel by default only when neither providers nor model exist yet
          advDetails.open = !state.providers.length && !state.selectedModel;

          // Auto-fetch live model lists (with native protocol + reasoning levels) on load
          const targets = new Map();
          if (state.selectedBaseUrl && (isLoopbackUrl(state.selectedBaseUrl) || data.config?.hasApiKey)) {
            targets.set(normalizeUrlKey(state.selectedBaseUrl), state.selectedBaseUrl);
          }
          for (const p of state.providers) {
            if (p.baseUrl && isLoopbackUrl(p.baseUrl)) {
              targets.set(normalizeUrlKey(p.baseUrl), p.baseUrl);
            }
          }
          for (const url of targets.values()) {
            void fetchModelsForEndpoint({ baseUrl: url, protocol: 'auto', silent: true });
          }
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

    if (req.method === 'POST' && url.pathname === '/api/models') {
      try {
        const body = await readJsonBody(req);
        const current = configStore.get();
        const rawProtocol = String(body.protocol || 'auto').trim().toLowerCase();
        const nextProtocol = rawProtocol === 'auto' || SUPPORTED_PROTOCOLS.includes(rawProtocol) ? rawProtocol : 'auto';
        const nextBaseUrl = body.baseUrl
          ? normalizeBaseUrl(body.baseUrl, nextProtocol === 'auto' ? 'openai' : nextProtocol)
          : current.baseUrl;
        const savedOrigin = (() => { try { return new URL(current.baseUrl).origin; } catch { return ''; } })();
        const nextOrigin = (() => { try { return new URL(nextBaseUrl).origin; } catch { return ''; } })();
        const explicitKey = typeof body.apiKey === 'string' && body.apiKey.trim();
        const sameOrigin = Boolean(savedOrigin && nextOrigin && savedOrigin === nextOrigin);

        const merged = {
          ...current,
          apiKey: explicitKey ? body.apiKey.trim() : (sameOrigin ? current.apiKey : ''),
          apiKeyEnv: 'apiKeyEnv' in body ? String(body.apiKeyEnv || '').trim() : (sameOrigin ? current.apiKeyEnv : '')
        };
        const { apiKey } = resolveEffectiveApiKey(merged, env);
        const result = await detectProtocolAndModels({
          protocol: nextProtocol,
          baseUrl: nextBaseUrl,
          apiKey,
          timeoutMs: 8000,
          fetcher
        });
        json(res, result.ok ? 200 : 400, result);
      } catch (err) {
        json(res, 400, { ok: false, error: err?.message || 'Failed to fetch models' });
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/test') {
      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) ac.abort(new Error('Client closed'));
      };
      res.on('close', onClose);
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
        const rawTimeout = Number(body.timeoutMs);
        const timeoutMs = Number.isFinite(rawTimeout)
          ? Math.min(Math.max(Math.round(rawTimeout), 3000), 60000)
          : current.timeoutMs;

        const merged = {
          ...current,
          protocol: nextProtocol,
          baseUrl: nextBaseUrl,
          timeoutMs,
          ...(body.model ? { model: String(body.model).trim() } : {}),
          reasoningEffort: 'reasoningEffort' in body ? String(body.reasoningEffort || '').trim().toLowerCase() : (current.reasoningEffort || ''),
          // Never forward a previously saved API key to a different origin unless explicitly supplied.
          apiKey: explicitKey ? body.apiKey.trim() : (sameOrigin ? current.apiKey : ''),
          apiKeyEnv: 'apiKeyEnv' in body ? String(body.apiKeyEnv || '').trim() : (sameOrigin ? current.apiKeyEnv : '')
        };
        const { apiKey } = resolveEffectiveApiKey(merged, env);
        const result = await testConnection({ ...merged, apiKey }, { fetcher, signal: ac.signal });
        if (!res.writableEnded && !res.destroyed) {
          json(res, result.ok ? 200 : 400, result);
        }
      } catch (err) {
        if (!res.writableEnded && !res.destroyed) {
          json(res, 400, { ok: false, error: err?.message || 'Test failed' });
        }
      } finally {
        res.removeListener('close', onClose);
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
