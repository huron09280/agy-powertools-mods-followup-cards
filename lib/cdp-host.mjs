import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devToolsPortFile } from './paths.mjs';
import { resolveEffectiveRuntimeConfig, toPublicConfig } from './config-store.mjs';

const HOST_BINDING = '__ptmodFollowupHost';
const RECEIVE_FN = '__ptmodFollowupReceive';
const HUB_PATH_RE = /^\/(?:$|c\/[a-zA-Z0-9_-]{4,128}(?:\/|$)|powertools|customizations|automations|plugins|settings|onboarding|login|signin|welcome)/;

export function isAntigravityHubTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  try {
    const url = new URL(target.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return false;
    return HUB_PATH_RE.test(url.pathname) || /Antigravity/i.test(String(target.title || ''));
  } catch {
    return false;
  }
}

export function shouldHealProbe(probe, expectedVersion = '') {
  if (!probe || typeof probe !== 'object') {
    return { heal: true, rebind: true, reason: 'invalid-probe' };
  }
  if (probe.readyState === 'loading') {
    return { heal: false, rebind: false, reason: 'loading' };
  }
  if (!probe.hasBinding) {
    return { heal: true, rebind: true, reason: 'missing-binding' };
  }
  if (!probe.alive) {
    return { heal: true, rebind: false, reason: 'unhealthy-client' };
  }
  if (expectedVersion && probe.version !== expectedVersion) {
    return { heal: true, rebind: false, reason: 'version-mismatch' };
  }
  return { heal: false, rebind: false, reason: 'healthy' };
}

function targetOriginOf(urlStr) {
  try {
    return new URL(urlStr).origin;
  } catch {
    return '';
  }
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Set();
    let seq = 0;

    const timeout = setTimeout(() => {
      try { socket.close(); } catch {}
      reject(new Error('CDP connect timeout'));
    }, 4000);

    const failPending = () => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP socket closed'));
      }
      pending.clear();
    };

    socket.addEventListener('error', () => {
      clearTimeout(timeout);
      reject(new Error('CDP socket error'));
    });
    socket.addEventListener('close', failPending);
    socket.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        clearTimeout(p.timer);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else {
        for (const fn of listeners) fn(msg);
      }
    });
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolve({
        socket,
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        send(method, params = {}, timeoutMs = 10000) {
          if (socket.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP socket not open'));
          }
          return new Promise((res, rej) => {
            const id = ++seq;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} timeout`));
            }, timeoutMs);
            pending.set(id, { resolve: res, reject: rej, timer });
            try {
              socket.send(JSON.stringify({ id, method, params }));
            } catch (err) {
              clearTimeout(timer);
              pending.delete(id);
              rej(err);
            }
          });
        }
      });
    });
  });
}

export function startCdpHost({
  version = '',
  configStore,
  generator,
  portFile = devToolsPortFile(),
  powertoolsSettingsPath,
  powertoolsProvidersPath,
  env = process.env,
  onLog = () => {}
} = {}) {
  const clientScriptPath = join(dirname(fileURLToPath(import.meta.url)), 'client-ui.js');
  const syncPaths = { settingsPath: powertoolsSettingsPath, providersPath: powertoolsProvidersPath };
  const attached = new Map(); // targetId -> { client, scriptId, origin, endpoint }
  let stopped = false;
  let polling = false;
  let lastError = '';
  let lastLoggedError = '';

  function noteError(msg) {
    lastError = String(msg || '');
    if (lastError && lastError !== lastLoggedError) {
      lastLoggedError = lastError;
      onLog(`CDP status: ${lastError}`);
    }
  }

  function safeJsonLiteral(value) {
    return JSON.stringify(value)
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
  }

  async function replyToRenderer(client, contextId, requestId, payload) {
    const expr = `globalThis.${RECEIVE_FN}?.(${safeJsonLiteral(requestId)},${safeJsonLiteral(payload)})`;
    await client.send('Runtime.evaluate', { expression: expr, contextId });
  }

  async function handleRpc(method, params) {
    const rawCfg = configStore.get();
    if (method === 'followup.getConfig') {
      return { ok: true, config: toPublicConfig(rawCfg, env, syncPaths) };
    }
    if (method === 'followup.generate') {
      const { config: cfg, apiKey } = resolveEffectiveRuntimeConfig(rawCfg, { env, ...syncPaths });
      if (!cfg.enabled) {
        return { ok: false, code: 'disabled', error: 'Follow-up cards are disabled' };
      }
      const startedAt = Date.now();
      const res = await generator.generate({
        conversationId: params?.conversationId || '',
        turnId: params?.turnId || '',
        turns: Array.isArray(params?.turns) ? params.turns : [],
        firstUserGoal: typeof params?.firstUserGoal === 'string' ? params.firstUserGoal : '',
        totalTurns: Number.isInteger(params?.totalTurns) ? params.totalTurns : undefined,
        excludeTexts: Array.isArray(params?.excludeTexts) ? params.excludeTexts : [],
        force: Boolean(params?.force),
        config: cfg,
        apiKey
      });
      if (res?.ok) {
        onLog(`Generated ${Array.isArray(res.suggestions) ? res.suggestions.length : 0} cards (mode=${res.mode || 'direct'}, cached=${Boolean(res.cached)}, model=${cfg.model || 'unset'}, ${Date.now() - startedAt}ms)`);
      } else {
        onLog(`Generate failed (code=${res?.code || 'unknown'}, model=${cfg.model || 'unset'}, ${Date.now() - startedAt}ms): ${res?.error || 'unknown'}`);
      }
      return res;
    }
    return { ok: false, code: 'unknown-method', error: `Unknown method: ${method}` };
  }

  function detachTarget(targetId, entry) {
    if (entry && attached.get(targetId) === entry) {
      attached.delete(targetId);
    }
    try { entry?.client?.socket?.close?.(); } catch {}
  }

  async function attachTarget(target) {
    const client = await connectCdp(target.webSocketDebuggerUrl);
    try {
      const scriptSource = readFileSync(clientScriptPath, 'utf8');

      client.onEvent(async event => {
        if (event?.method !== 'Runtime.bindingCalled') return;
        if (event?.params?.name !== HOST_BINDING) return;
        let req;
        try { req = JSON.parse(event.params.payload); } catch { return; }
        let reply;
        try {
          reply = await handleRpc(req.method, req.params || {});
        } catch (err) {
          reply = { ok: false, error: err?.message || 'Internal error' };
        }
        try {
          await replyToRenderer(client, event.params.executionContextId, req.id, reply);
        } catch {}
      });

      await Promise.all([
        client.send('Runtime.enable'),
        client.send('Page.enable'),
        client.send('Runtime.addBinding', { name: HOST_BINDING })
      ]);

      const [installed, evalRes] = await Promise.all([
        client.send('Page.addScriptToEvaluateOnNewDocument', { source: scriptSource }),
        client.send('Runtime.evaluate', { expression: scriptSource })
      ]);
      if (evalRes?.exceptionDetails) {
        if (installed?.identifier) {
          await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: installed.identifier }).catch(() => {});
        }
        throw new Error(evalRes.exceptionDetails.text || 'Client script evaluation failed');
      }

      const entry = {
        client,
        scriptId: installed?.identifier || '',
        origin: targetOriginOf(target.url),
        endpoint: target.webSocketDebuggerUrl
      };
      const dropIfCurrent = () => {
        if (attached.get(target.id) === entry) attached.delete(target.id);
      };
      client.socket.addEventListener('close', dropIfCurrent);
      client.socket.addEventListener('error', dropIfCurrent);

      attached.set(target.id, entry);
      onLog(`Attached to Antigravity window ${target.id}`);
    } catch (err) {
      try { client.socket.close(); } catch {}
      throw err;
    }
  }

  async function probeAndHealTarget(target, entry) {
    const nextOrigin = targetOriginOf(target.url);
    if (
      !entry ||
      entry.client.socket.readyState !== WebSocket.OPEN ||
      entry.origin !== nextOrigin ||
      entry.endpoint !== target.webSocketDebuggerUrl
    ) {
      detachTarget(target.id, entry);
      return 'reattach';
    }

    const probeExpr = `(() => ({
      readyState: typeof document !== 'undefined' ? document.readyState : '',
      hasBinding: typeof globalThis.${HOST_BINDING} === 'function',
      alive: Boolean(globalThis.__ptmodFollowupCards?.isHealthy?.()),
      version: String(globalThis.__ptmodFollowupCards?.version || '')
    }))()`;

    let probeRes;
    try {
      probeRes = await entry.client.send('Runtime.evaluate', {
        expression: probeExpr,
        returnByValue: true
      }, 3500);
    } catch {
      detachTarget(target.id, entry);
      return 'reattach';
    }

    if (probeRes?.exceptionDetails) {
      detachTarget(target.id, entry);
      return 'reattach';
    }

    const decision = shouldHealProbe(probeRes?.result?.value, version);
    if (!decision.heal) return 'ok';

    try {
      const scriptSource = readFileSync(clientScriptPath, 'utf8');
      if (decision.rebind) {
        await entry.client.send('Runtime.addBinding', { name: HOST_BINDING }, 4000);
      }
      if (!entry.scriptId || decision.reason === 'version-mismatch') {
        if (entry.scriptId) {
          await entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.scriptId }, 3000).catch(() => {});
        }
        const installed = await entry.client.send('Page.addScriptToEvaluateOnNewDocument', { source: scriptSource }, 4000);
        entry.scriptId = installed?.identifier || '';
      }
      const evalRes = await entry.client.send('Runtime.evaluate', { expression: scriptSource }, 5000);
      if (evalRes?.exceptionDetails) {
        throw new Error(evalRes.exceptionDetails.text || 'Self-heal evaluation failed');
      }
      onLog(`Self-healed Antigravity window ${target.id} (${decision.reason})`);
      return 'healed';
    } catch {
      detachTarget(target.id, entry);
      return 'reattach';
    }
  }

  async function broadcastConfigUpdate() {
    const pub = toPublicConfig(configStore.get(), env, syncPaths);
    const expr = `globalThis.__ptmodFollowupCards?.updateConfig?.(${safeJsonLiteral(pub)})`;
    for (const { client } of attached.values()) {
      void client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
    }
  }

  async function poll() {
    if (stopped || polling) return;
    polling = true;
    try {
      const rawPort = readFileSync(portFile, 'utf8').split('\n')[0].trim();
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        noteError('DevToolsActivePort does not contain a valid port');
        return;
      }
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(4000)
      });
      if (!res.ok) {
        noteError(`CDP list failed (${res.status})`);
        return;
      }
      const targets = await res.json();
      if (!Array.isArray(targets)) return;

      const hubTargets = targets.filter(t => {
        if (isAntigravityHubTarget(t)) return true;
        const prev = attached.get(t?.id);
        return Boolean(prev && t?.type === 'page' && t?.webSocketDebuggerUrl && targetOriginOf(t.url) === prev.origin);
      });
      const hubIds = new Set(hubTargets.map(t => t.id));
      for (const [id, entry] of [...attached.entries()]) {
        if (!hubIds.has(id)) detachTarget(id, entry);
      }

      const hubCandidates = hubTargets.length;
      for (const t of hubTargets) {
        if (stopped) break;
        const existing = attached.get(t.id);
        if (existing) {
          const outcome = await probeAndHealTarget(t, existing);
          if (outcome === 'ok' || outcome === 'healed') continue;
        }
        try {
          await attachTarget(t);
          lastError = '';
          lastLoggedError = '';
        } catch (err) {
          noteError(`Attach failed for ${t.id}: ${err?.message || 'unknown error'}`);
        }
      }
      if (hubCandidates > 0 && attached.size > 0) {
        lastError = '';
        lastLoggedError = '';
      }
      if (!hubCandidates && !attached.size) {
        const summary = targets
          .filter(t => t?.type === 'page')
          .slice(0, 4)
          .map(t => {
            try {
              const u = new URL(t.url);
              if (u.protocol === 'data:') return 'data:...';
              return `${u.protocol}//${u.hostname}${u.pathname}`;
            } catch {
              return String(t?.type || '');
            }
          })
          .join(', ');
        noteError(`No matching Antigravity hub page found (pages: ${summary || 'none'})`);
      }
    } catch (err) {
      noteError(err?.code === 'ENOENT'
        ? 'Antigravity debug port not detected yet (enable via Agy Powertools or --remote-debugging-port)'
        : (err?.message || 'CDP poll failed'));
    } finally {
      polling = false;
    }
  }

  const timer = setInterval(() => { void poll(); }, 3000);
  timer.unref?.();
  void poll();

  return {
    broadcastConfigUpdate,
    status() {
      return {
        attachedWindows: attached.size,
        connected: attached.size > 0,
        lastError
      };
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      for (const [id, entry] of attached.entries()) {
        try {
          if (entry.scriptId) {
            await entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.scriptId });
          }
          await entry.client.send('Runtime.evaluate', {
            expression: 'try { globalThis.__ptmodFollowupCards?.dispose?.(); delete globalThis.__ptmodFollowupCards; } catch {}'
          });
        } catch {}
        try { entry.client.socket.close(); } catch {}
        attached.delete(id);
      }
    }
  };
}
