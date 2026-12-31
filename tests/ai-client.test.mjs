import test from 'node:test';
import assert from 'node:assert/strict';
import { completeText, detectProtocolAndModels, listModels, redactSecret, testConnection } from '../lib/ai-client.mjs';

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

test('listModels and detectProtocolAndModels parse native_endpoints, reasoning_levels, and fallback across protocols', async () => {
  // OpenAI / Magpie style with per-model native_endpoints & reasoning_levels
  const magpieRes = await detectProtocolAndModels({
    protocol: 'auto',
    baseUrl: 'http://127.0.0.1:3425/v1',
    fetcher: makeMockFetcher(url => {
      assert.equal(url, 'http://127.0.0.1:3425/v1/models');
      return {
        body: {
          data: [
            {
              id: 'codex/gpt-6.3-astra',
              display_name: 'GPT-6.3 Astra',
              native_endpoints: ['/v1/responses'],
              reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max']
            },
            {
              id: 'gemini-web/gemini-4-hydrogen',
              display_name: 'Gemini 4 Hydrogen',
              native_endpoints: ['/v1/chat/completions'],
              supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'invalid' }]
            }
          ]
        }
      };
    })
  });
  assert.equal(magpieRes.ok, true);
  assert.equal(magpieRes.protocol, 'openai');
  assert.equal(magpieRes.models.length, 2);
  assert.equal(magpieRes.models[0].protocol, 'openai-responses');
  assert.deepEqual(magpieRes.models[0].reasoningLevels, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(magpieRes.models[1].protocol, 'openai');
  assert.deepEqual(magpieRes.models[1].reasoningLevels, ['low', 'high']);

  // Anthropic /v1/models
  const anthRes = await listModels({
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant-test-1234',
    fetcher: makeMockFetcher((url, init) => {
      assert.equal(url, 'https://api.anthropic.com/v1/models');
      assert.equal(init.headers['x-api-key'], 'sk-ant-test-1234');
      assert.equal(init.headers['anthropic-version'], '2023-06-01');
      return { body: { data: [{ id: 'claude-sonnet-4', display_name: 'Claude Sonnet 4' }] } };
    })
  });
  assert.equal(anthRes.ok, true);
  assert.equal(anthRes.protocol, 'anthropic');
  assert.equal(anthRes.models[0].id, 'claude-sonnet-4');

  // Gemini /v1beta/models
  const gemRes = await listModels({
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: 'AIzaTestModelsKey123',
    fetcher: makeMockFetcher((url, init) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models');
      assert.equal(init.headers['x-goog-api-key'], 'AIzaTestModelsKey123');
      return { body: { models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }] } };
    })
  });
  assert.equal(gemRes.ok, true);
  assert.equal(gemRes.protocol, 'gemini');
  assert.equal(gemRes.models[0].id, 'gemini-2.5-flash');

  // OpenAI 404 -> Anthropic fallback
  const calls = [];
  const fbRes = await detectProtocolAndModels({
    protocol: 'auto',
    baseUrl: 'https://proxy.example.com',
    apiKey: 'sk-proxy-1234',
    fetcher: makeMockFetcher(url => {
      calls.push(url);
      if (url === 'https://proxy.example.com/models') {
        return { status: 404, body: { error: { message: 'Not Found' } } };
      }
      if (url === 'https://proxy.example.com/v1/models') {
        return { body: { data: [{ id: 'claude-haiku-4', native_endpoints: ['/v1/messages'] }] } };
      }
      return { status: 404, body: '' };
    })
  });
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.protocol, 'anthropic');
  assert.deepEqual(calls, ['https://proxy.example.com/models', 'https://proxy.example.com/v1/models']);
});

test('completeText dispatches reasoning_effort none and retries without it on 400 rejection', async () => {
  const bodies = [];
  const res = await completeText({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'strict-model',
    reasoningEffort: 'none',
    apiKey: 'sk-test-123456',
    userPrompt: 'hi',
    fetcher: makeMockFetcher((_url, init) => {
      bodies.push(JSON.parse(init.body));
      if (bodies.length === 1) {
        return { status: 400, body: { error: { message: 'unsupported reasoning_effort' } } };
      }
      return { body: { choices: [{ message: { content: 'OK_FALLBACK' } }] } };
    })
  });
  assert.equal(res.ok, true);
  assert.equal(res.text, 'OK_FALLBACK');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].reasoning_effort, 'none');
  assert.equal('reasoning_effort' in bodies[1], false);
});

test('testConnection forwards signal abort and reasoningEffort', async () => {
  const ac = new AbortController();
  ac.abort(new Error('cancelled'));
  const aborted = await testConnection({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    apiKey: 'sk-test-123456',
    timeoutMs: 15000
  }, { signal: ac.signal });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.code, 'aborted');

  let seenBody = null;
  const ok = await testConnection({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    reasoningEffort: 'low',
    apiKey: 'sk-test-123456',
    timeoutMs: 5000
  }, {
    fetcher: makeMockFetcher((_url, init) => {
      seenBody = JSON.parse(init.body);
      return { body: { choices: [{ message: { content: 'OK' } }] } };
    })
  });
  assert.equal(ok.ok, true);
  assert.equal(seenBody.reasoning_effort, 'low');
});
