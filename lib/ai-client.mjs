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
  timeoutMs = 15000,
  signal,
  fetcher = globalThis.fetch
} = {}) {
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
      ...(cleanEffort && cleanEffort !== 'none' ? { reasoning_effort: cleanEffort } : {}),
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
      ...(cleanEffort && cleanEffort !== 'none' ? { reasoning: { effort: cleanEffort } } : {}),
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
      temperature,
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

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(signal?.reason || new Error('Aborted'));
  if (signal) {
    if (signal.aborted) return { ok: false, code: 'aborted', error: 'Request aborted' };
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), Math.max(3000, Number(timeoutMs) || 15000));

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

export async function testConnection(config, { fetcher = globalThis.fetch } = {}) {
  const startedAt = Date.now();
  const res = await completeText({
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    userPrompt: 'Reply with OK',
    maxTokens: 16,
    temperature: 0,
    timeoutMs: Math.min(Number(config.timeoutMs) || 12000, 12000),
    fetcher
  });
  return {
    ...res,
    latencyMs: Date.now() - startedAt
  };
}
