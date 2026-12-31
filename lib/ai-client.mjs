import { DEFAULT_BASE_URLS, isLoopbackBaseUrl, normalizeBaseUrl } from './config-store.mjs';

export function redactSecret(text, secret) {
  let out = String(text || '');
  const s = String(secret || '').trim();
  if (s && s.length >= 4) {
    out = out.split(s).join('[REDACTED]');
  }
  return out
    .replace(/\b(?:sk|pk|rk|key|AIza)[-_A-Za-z0-9]{12,}\b/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{12,}/gi, 'Bearer [REDACTED]');
}

function buildEndpointUrl(protocol, baseUrl, model) {
  const base = normalizeBaseUrl(baseUrl, protocol).replace(/\/+$/, '');
  if (protocol === 'openai') {
    if (/\/chat\/completions$/i.test(base)) return base;
    return `${base}/chat/completions`;
  }
  if (protocol === 'openai-responses') {
    if (/\/responses$/i.test(base)) return base;
    return `${base}/responses`;
  }
  if (protocol === 'anthropic') {
    if (/\/v1\/messages$/i.test(base)) return base;
    if (/\/v1$/i.test(base)) return `${base}/messages`;
    return `${base}/v1/messages`;
  }
  if (protocol === 'gemini') {
    const cleanModel = encodeURIComponent(String(model || '').replace(/^models\//, ''));
    if (/\/v1beta$/i.test(base) || /\/v1$/i.test(base)) {
      return `${base}/models/${cleanModel}:generateContent`;
    }
    return `${base}/v1beta/models/${cleanModel}:generateContent`;
  }
  throw new Error(`Unsupported protocol: ${protocol}`);
}

function extractResponseText(protocol, data) {
  if (!data || typeof data !== 'object') return '';
  if (protocol === 'openai') {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(p => (typeof p === 'string' ? p : String(p?.text || ''))).join('');
    }
    return '';
  }
  if (protocol === 'openai-responses') {
    if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text;
    const output = Array.isArray(data.output) ? data.output : [];
    const parts = [];
    for (const item of output) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (typeof c?.text === 'string') parts.push(c.text);
        }
      }
    }
    return parts.join('');
  }
  if (protocol === 'anthropic') {
    const blocks = Array.isArray(data.content) ? data.content : [];
    return blocks
      .filter(b => b?.type === 'text' && typeof b.text === 'string')
      .map(b => b.text)
      .join('');
  }
  if (protocol === 'gemini') {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts.map(p => (typeof p?.text === 'string' ? p.text : '')).join('');
  }
  return '';
}

export async function completeText({
  protocol = 'openai',
  baseUrl = '',
  model = '',
  reasoningEffort = '',
  apiKey = '',
  systemPrompt = '',
  userPrompt = '',
  maxTokens = 768,
  temperature = 0.45,
  timeoutMs = 45000,
  signal,
  fetcher = globalThis.fetch
} = {}) {
  const startedAt = Date.now();
  const cleanProtocol = String(protocol || 'openai').trim().toLowerCase();
  const cleanModel = String(model || '').trim();
  const cleanEffort = String(reasoningEffort || '').trim().toLowerCase();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanModel) {
    return { ok: false, code: 'missing-model', error: 'Model is not configured' };
  }
  let url;
  try {
    url = buildEndpointUrl(cleanProtocol, baseUrl || DEFAULT_BASE_URLS[cleanProtocol], cleanModel);
  } catch (err) {
    return { ok: false, code: 'invalid-url', error: redactSecret(err.message, cleanKey) };
  }
  if (!cleanKey && !isLoopbackBaseUrl(url)) {
    return { ok: false, code: 'missing-api-key', error: 'API key is not configured' };
  }

  const headers = { 'Content-Type': 'application/json' };
  let body;

  if (cleanProtocol === 'openai') {
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    body = {
      model: cleanModel,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: userPrompt }
      ],
      max_tokens: maxTokens,
      temperature,
      ...(cleanEffort ? { reasoning_effort: cleanEffort } : {}),
      stream: false
    };
  } else if (cleanProtocol === 'openai-responses') {
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
    body = {
      model: cleanModel,
      ...(systemPrompt ? { instructions: systemPrompt } : {}),
      input: userPrompt,
      max_output_tokens: maxTokens,
      temperature,
      ...(cleanEffort ? { reasoning: { effort: cleanEffort } } : {}),
      stream: false
    };
  } else if (cleanProtocol === 'anthropic') {
    if (cleanKey) headers['x-api-key'] = cleanKey;
    headers['anthropic-version'] = '2023-06-01';
    body = {
      model: cleanModel,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: 'user', content: userPrompt }],
      max_tokens: maxTokens,
      stream: false
    };
  } else if (cleanProtocol === 'gemini') {
    if (cleanKey) headers['x-goog-api-key'] = cleanKey;
    body = {
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature
      }
    };
  } else {
    return { ok: false, code: 'unsupported-protocol', error: `Unsupported protocol: ${cleanProtocol}` };
  }

  const totalBudgetMs = Math.max(3000, Number(timeoutMs) || 45000);
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason || new Error('Aborted'));
  if (signal) {
    if (signal.aborted) return { ok: false, code: 'aborted', error: 'Request aborted' };
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), totalBudgetMs);

  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const rawText = await res.text();
    if (!res.ok) {
      let detail = rawText.slice(0, 240);
      try {
        const parsed = JSON.parse(rawText);
        detail = String(parsed?.error?.message || parsed?.message || detail);
      } catch {}
      // If provider rejects reasoning_effort/reasoning on 400/422, retry once without it
      if (
        cleanEffort &&
        (cleanProtocol === 'openai' || cleanProtocol === 'openai-responses') &&
        (res.status === 400 || res.status === 422) &&
        /reasoning|effort/i.test(`${detail} ${rawText.slice(0, 400)}`)
      ) {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onParentAbort);
        const remainingMs = Math.max(3000, totalBudgetMs - (Date.now() - startedAt));
        return completeText({
          protocol: cleanProtocol,
          baseUrl,
          model: cleanModel,
          reasoningEffort: '',
          apiKey,
          systemPrompt,
          userPrompt,
          maxTokens,
          temperature,
          timeoutMs: remainingMs,
          signal,
          fetcher
        });
      }
      return {
        ok: false,
        code: `http-${res.status}`,
        status: res.status,
        error: redactSecret(`HTTP ${res.status}: ${detail}`, cleanKey)
      };
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return { ok: false, code: 'invalid-json', error: 'Provider returned non-JSON response' };
    }
    const text = extractResponseText(cleanProtocol, data).trim();
    if (!text) {
      return { ok: false, code: 'empty-response', error: 'Provider returned empty content' };
    }
    return { ok: true, text };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, code: 'aborted', error: 'Request aborted' };
    }
    if (controller.signal.aborted) {
      return { ok: false, code: 'timeout', error: 'Request timed out' };
    }
    return {
      ok: false,
      code: 'network-error',
      error: redactSecret(err?.message || 'Network request failed', cleanKey)
    };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

export async function testConnection(config, { fetcher = globalThis.fetch, signal } = {}) {
  const startedAt = Date.now();
  const res = await completeText({
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    model: config.model,
    reasoningEffort: config.reasoningEffort || '',
    apiKey: config.apiKey,
    userPrompt: 'Reply with OK',
    maxTokens: 16,
    temperature: 0,
    timeoutMs: Math.min(Math.max(Number(config.timeoutMs) || 30000, 3000), 60000),
    signal,
    fetcher
  });
  return {
    ...res,
    latencyMs: Date.now() - startedAt
  };
}

const SUPPORTED_REASONING_LEVELS = Object.freeze([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
]);

const KNOWN_PROTOCOLS = Object.freeze(['openai', 'openai-responses', 'anthropic', 'gemini']);

function buildModelsUrl(protocol, baseUrl) {
  const normalizedBase = normalizeBaseUrl(baseUrl || DEFAULT_BASE_URLS[protocol] || DEFAULT_BASE_URLS.openai, protocol).replace(/\/+$/, '');
  if (protocol === 'openai' || protocol === 'openai-responses') {
    const stripped = normalizedBase.replace(/\/(?:chat\/completions|responses)$/i, '');
    if (/\/models$/i.test(stripped)) return { url: stripped, baseUrl: stripped.replace(/\/models$/i, '') };
    return { url: `${stripped}/models`, baseUrl: stripped };
  }
  if (protocol === 'anthropic') {
    if (/\/v1\/messages$/i.test(normalizedBase)) {
      return { url: normalizedBase.replace(/\/v1\/messages$/i, '/v1/models'), baseUrl: normalizedBase.replace(/\/v1\/messages$/i, '') };
    }
    if (/\/v1\/models$/i.test(normalizedBase)) {
      return { url: normalizedBase, baseUrl: normalizedBase.replace(/\/v1\/models$/i, '') };
    }
    if (/\/v1$/i.test(normalizedBase)) {
      return { url: `${normalizedBase}/models`, baseUrl: normalizedBase.replace(/\/v1$/i, '') };
    }
    return { url: `${normalizedBase}/v1/models`, baseUrl: normalizedBase };
  }
  if (protocol === 'gemini') {
    if (/\/models$/i.test(normalizedBase)) {
      return { url: normalizedBase, baseUrl: normalizedBase.replace(/\/models$/i, '') };
    }
    if (/\/v1beta$/i.test(normalizedBase) || /\/v1$/i.test(normalizedBase)) {
      return { url: `${normalizedBase}/models`, baseUrl: normalizedBase };
    }
    return { url: `${normalizedBase}/v1beta/models`, baseUrl: normalizedBase };
  }
  throw new Error(`Unsupported protocol: ${protocol}`);
}

function inferModelProtocol(item, fallbackProtocol) {
  const endpoints = Array.isArray(item?.native_endpoints)
    ? item.native_endpoints.map(e => String(e || '').toLowerCase())
    : [];
  if (endpoints.some(e => e.includes('/chat/completions'))) return 'openai';
  if (endpoints.some(e => e.includes('/responses'))) return 'openai-responses';
  if (endpoints.some(e => e.includes('/messages'))) return 'anthropic';
  if (endpoints.some(e => e.includes(':generatecontent') || e.includes('/generatecontent'))) return 'gemini';
  return fallbackProtocol;
}

function extractReasoningLevels(item) {
  const raw = Array.isArray(item?.reasoning_levels)
    ? item.reasoning_levels
    : (Array.isArray(item?.supported_reasoning_levels) ? item.supported_reasoning_levels : []);
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const val = String(typeof entry === 'string' ? entry : (entry?.effort || '')).trim().toLowerCase();
    if (!val || seen.has(val) || !SUPPORTED_REASONING_LEVELS.includes(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function parseModelsResponse(protocol, data) {
  if (!data || typeof data !== 'object') return [];
  const seen = new Set();
  const out = [];
  if (Array.isArray(data.data)) {
    for (const item of data.data) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        displayName: String(item.display_name || item.name || id).trim(),
        protocol: inferModelProtocol(item, protocol),
        reasoningLevels: extractReasoningLevels(item)
      });
    }
    return out;
  }
  if (Array.isArray(data.models)) {
    for (const item of data.models) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.name || item.id || '').replace(/^models\//, '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        displayName: String(item.displayName || item.display_name || id).trim(),
        protocol: protocol === 'gemini' ? 'gemini' : inferModelProtocol(item, protocol),
        reasoningLevels: extractReasoningLevels(item)
      });
    }
    return out;
  }
  return out;
}

export async function listModels({
  protocol = 'openai',
  baseUrl = '',
  apiKey = '',
  timeoutMs = 8000,
  signal,
  fetcher = globalThis.fetch
} = {}) {
  const startedAt = Date.now();
  const cleanProtocol = String(protocol || 'openai').trim().toLowerCase();
  const cleanKey = String(apiKey || '').trim();
  if (!KNOWN_PROTOCOLS.includes(cleanProtocol)) {
    return { ok: false, code: 'unsupported-protocol', error: `Unsupported protocol: ${cleanProtocol}`, latencyMs: 0 };
  }
  let built;
  try {
    built = buildModelsUrl(cleanProtocol, baseUrl);
  } catch (err) {
    return { ok: false, code: 'invalid-url', error: redactSecret(err.message, cleanKey), latencyMs: Date.now() - startedAt };
  }
  if (!cleanKey && !isLoopbackBaseUrl(built.url)) {
    return { ok: false, code: 'missing-api-key', error: 'API key is not configured', latencyMs: Date.now() - startedAt };
  }

  const headers = { Accept: 'application/json' };
  if (cleanProtocol === 'openai' || cleanProtocol === 'openai-responses') {
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
  } else if (cleanProtocol === 'anthropic') {
    if (cleanKey) headers['x-api-key'] = cleanKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (cleanProtocol === 'gemini') {
    if (cleanKey) headers['x-goog-api-key'] = cleanKey;
  }

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason || new Error('Aborted'));
  if (signal) {
    if (signal.aborted) return { ok: false, code: 'aborted', error: 'Request aborted', latencyMs: Date.now() - startedAt };
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), Math.max(1000, Number(timeoutMs) || 8000));

  try {
    const res = await fetcher(built.url, {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    const rawText = await res.text();
    if (!res.ok) {
      let detail = rawText.slice(0, 240);
      try {
        const parsed = JSON.parse(rawText);
        detail = String(parsed?.error?.message || parsed?.message || detail);
      } catch {}
      return {
        ok: false,
        code: `http-${res.status}`,
        status: res.status,
        error: redactSecret(`HTTP ${res.status}: ${detail}`, cleanKey),
        latencyMs: Date.now() - startedAt
      };
    }
    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        code: 'invalid-json',
        error: 'Provider returned non-JSON response',
        latencyMs: Date.now() - startedAt
      };
    }
    if (!data || typeof data !== 'object' || (!Array.isArray(data.data) && !Array.isArray(data.models))) {
      return {
        ok: false,
        code: 'invalid-schema',
        error: 'Provider returned unrecognized models payload',
        latencyMs: Date.now() - startedAt
      };
    }
    const models = parseModelsResponse(cleanProtocol, data);
    return {
      ok: true,
      protocol: cleanProtocol,
      baseUrl: built.baseUrl,
      models,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    if (signal?.aborted) {
      return { ok: false, code: 'aborted', error: 'Request aborted', latencyMs: Date.now() - startedAt };
    }
    if (controller.signal.aborted) {
      return { ok: false, code: 'timeout', error: 'Request timed out', latencyMs: Date.now() - startedAt };
    }
    return {
      ok: false,
      code: 'network-error',
      error: redactSecret(err?.message || 'Network request failed', cleanKey),
      latencyMs: Date.now() - startedAt
    };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

export async function detectProtocolAndModels({
  protocol = 'auto',
  baseUrl = '',
  apiKey = '',
  timeoutMs = 8000,
  signal,
  fetcher = globalThis.fetch
} = {}) {
  const startedAt = Date.now();
  const preferred = String(protocol || 'auto').trim().toLowerCase();
  const lowerUrl = String(baseUrl || '').toLowerCase();

  const rawOrder = [];
  if (KNOWN_PROTOCOLS.includes(preferred)) {
    rawOrder.push(preferred);
  }
  if (lowerUrl.includes('anthropic')) {
    rawOrder.push('anthropic', 'openai', 'gemini');
  } else if (lowerUrl.includes('generativelanguage.googleapis.com') || lowerUrl.includes('gemini')) {
    rawOrder.push('gemini', 'openai', 'anthropic');
  } else {
    rawOrder.push('openai', 'anthropic', 'gemini');
  }

  const candidates = [];
  const seenUrl = new Set();
  for (const proto of rawOrder) {
    if (candidates.includes(proto)) continue;
    let urlKey = proto;
    try {
      const built = buildModelsUrl(proto, baseUrl);
      urlKey = built.url.toLowerCase();
    } catch {}
    // Avoid probing both openai and openai-responses when they map to the exact same /models URL
    if (seenUrl.has(urlKey) && (proto === 'openai' || proto === 'openai-responses')) continue;
    seenUrl.add(urlKey);
    candidates.push(proto);
  }

  const deadline = startedAt + Math.max(1500, Number(timeoutMs) || 8000);
  let emptyFallback = null;
  let bestError = null;

  for (const proto of candidates) {
    if (signal?.aborted) {
      return { ok: false, code: 'aborted', error: 'Request aborted', latencyMs: Date.now() - startedAt };
    }
    const remaining = Math.max(1000, deadline - Date.now());
    const res = await listModels({
      protocol: proto,
      baseUrl,
      apiKey,
      timeoutMs: remaining,
      signal,
      fetcher
    });
    if (res.ok) {
      if (res.models.length > 0) {
        return { ...res, latencyMs: Date.now() - startedAt };
      }
      if (!emptyFallback) emptyFallback = { ...res, latencyMs: Date.now() - startedAt };
      continue;
    }
    // Prefer auth errors over 404/network/schema errors
    if (!bestError) {
      bestError = res;
    } else if (
      (res.status === 401 || res.status === 403) &&
      bestError.status !== 401 &&
      bestError.status !== 403
    ) {
      bestError = res;
    } else if (
      bestError.status === 404 &&
      res.status &&
      res.status !== 404
    ) {
      bestError = res;
    }
    if (res.code === 'missing-api-key' || res.code === 'invalid-url') {
      return { ...res, latencyMs: Date.now() - startedAt };
    }
  }

  if (emptyFallback) return emptyFallback;
  return {
    ...(bestError || { ok: false, code: 'detect-failed', error: 'Failed to fetch models list' }),
    latencyMs: Date.now() - startedAt
  };
}
