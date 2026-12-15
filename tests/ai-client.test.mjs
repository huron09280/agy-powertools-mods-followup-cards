import test from 'node:test';
import assert from 'node:assert/strict';
import { completeText, redactSecret, testConnection } from '../lib/ai-client.mjs';

function makeMockFetcher(handler) {
  return async (url, init) => {
    const out = await handler(url, init);
    return {
      ok: (out.status || 200) >= 200 && (out.status || 200) < 300,
      status: out.status || 200,
      text: async () => (typeof out.body === 'string' ? out.body : JSON.stringify(out.body))
    };
  };
}

test('completeText supports openai, openai-responses, anthropic, and gemini protocols', async () => {
  const seen = [];
  const fetcher = makeMockFetcher((url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.endsWith('/chat/completions')) {
      return { body: { choices: [{ message: { content: 'openai-ok' } }] } };
    }
    if (url.endsWith('/responses')) {
      return { body: { output_text: 'responses-ok' } };
    }
    if (url.endsWith('/v1/messages')) {
      return { body: { content: [{ type: 'text', text: 'anthropic-ok' }] } };
    }
    if (url.includes(':generateContent')) {
      return { body: { candidates: [{ content: { parts: [{ text: 'gemini-ok' }] } }] } };
    }
    return { status: 404, body: 'not found' };
  });

  const r1 = await completeText({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm1', apiKey: 'sk-111122223333', userPrompt: 'hi', fetcher });
  assert.equal(r1.ok, true);
  assert.equal(r1.text, 'openai-ok');

  const r2 = await completeText({ protocol: 'openai-responses', baseUrl: 'https://api.example.com/v1', model: 'm2', apiKey: 'sk-111122223333', userPrompt: 'hi', fetcher });
  assert.equal(r2.ok, true);
  assert.equal(r2.text, 'responses-ok');

  const r3 = await completeText({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-haiku', apiKey: 'sk-ant-11112222', userPrompt: 'hi', fetcher });
  assert.equal(r3.ok, true);
  assert.equal(r3.text, 'anthropic-ok');
  assert.equal(seen[2].headers['x-api-key'], 'sk-ant-11112222');

  const r4 = await completeText({ protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash', apiKey: 'AIzaTestKey1234567890', userPrompt: 'hi', fetcher });
  assert.equal(r4.ok, true);
  assert.equal(r4.text, 'gemini-ok');
  assert.equal(seen[3].headers['x-goog-api-key'], 'AIzaTestKey1234567890');
});

test('completeText redacts API keys from HTTP errors', async () => {
  const secret = 'sk-supersecretkey987654321';
  const fetcher = makeMockFetcher(() => ({
    status: 401,
    body: { error: { message: `Invalid key ${secret}` } }
  }));

  const res = await completeText({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    apiKey: secret,
    userPrompt: 'hi',
    fetcher
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'http-401');
  assert.ok(!res.error.includes(secret));
  assert.equal(redactSecret(`Bearer ${secret}`, secret), 'Bearer [REDACTED]');
});

test('completeText omits empty auth headers on loopback anthropic and gemini gateways', async () => {
  const seen = [];
  const fetcher = makeMockFetcher((url, init) => {
    seen.push(init.headers);
    if (url.includes('/v1/messages')) return { body: { content: [{ type: 'text', text: 'ok' }] } };
    return { body: { candidates: [{ content: { parts: [{ text: 'ok' }] } }] } };
  });

  const a = await completeText({ protocol: 'anthropic', baseUrl: 'http://127.0.0.1:8080', model: 'm1', apiKey: '', userPrompt: 'hi', fetcher });
  assert.equal(a.ok, true);
  assert.equal('x-api-key' in seen[0], false);

  const g = await completeText({ protocol: 'gemini', baseUrl: 'http://localhost:8080', model: 'm2', apiKey: '', userPrompt: 'hi', fetcher });
  assert.equal(g.ok, true);
  assert.equal('x-goog-api-key' in seen[1], false);
});

test('completeText and testConnection omit temperature for anthropic protocol while keeping it for other protocols', async () => {
  const seen = [];
  const fetcher = makeMockFetcher((url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith('/chat/completions')) {
      return { body: { choices: [{ message: { content: 'OK' } }] } };
    }
    if (url.endsWith('/responses')) {
      return { body: { output_text: 'OK' } };
    }
    if (url.endsWith('/v1/messages')) {
      return { body: { content: [{ type: 'text', text: 'OK' }] } };
    }
    if (url.includes(':generateContent')) {
      return { body: { candidates: [{ content: { parts: [{ text: 'OK' }] } }] } };
    }
    return { status: 404, body: 'not found' };
  });

  const aComplete = await completeText({
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-5',
    apiKey: 'sk-ant-11112222',
    userPrompt: 'hi',
    temperature: 0.5,
    fetcher
  });
  assert.equal(aComplete.ok, true);
  assert.equal('temperature' in seen[0].body, false);

  const aConn = await testConnection({
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-5',
    apiKey: 'sk-ant-11112222'
  }, { fetcher });
  assert.equal(aConn.ok, true);
  assert.equal('temperature' in seen[1].body, false);

  const oComplete = await completeText({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    apiKey: 'sk-111122223333',
    userPrompt: 'hi',
    temperature: 0.5,
    fetcher
  });
  assert.equal(oComplete.ok, true);
  assert.equal(seen[2].body.temperature, 0.5);

  const rComplete = await completeText({
    protocol: 'openai-responses',
    baseUrl: 'https://api.example.com/v1',
    model: 'o4-mini',
    apiKey: 'sk-111122223333',
    userPrompt: 'hi',
    temperature: 0.5,
    fetcher
  });
  assert.equal(rComplete.ok, true);
  assert.equal(seen[3].body.temperature, 0.5);

  const gComplete = await completeText({
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    apiKey: 'AIzaTestKey1234567890',
    userPrompt: 'hi',
    temperature: 0.5,
    fetcher
  });
  assert.equal(gComplete.ok, true);
  assert.equal(seen[4].body.generationConfig.temperature, 0.5);
});
