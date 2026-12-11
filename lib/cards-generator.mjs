import { createHash } from 'node:crypto';
import { completeText, redactSecret } from './ai-client.mjs';

const MAX_PROMPT_CHARS = 160;
const MAX_TITLE_CHARS = 18;
const MAX_TURN_SNIPPET = 700;

export function normalizeText(raw, maxLen = MAX_PROMPT_CHARS) {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^["'`「『【\[]+|["'`」』】\]]+$/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function normalizeCompareKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function isNearDuplicate(a, b) {
  const ka = normalizeCompareKey(a);
  const kb = normalizeCompareKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const shorter = ka.length <= kb.length ? ka : kb;
  const longer = ka.length <= kb.length ? kb : ka;
  return shorter.length >= 6 && longer.includes(shorter);
}

export function deriveShortTitle(prompt, fallbackIndex = 1) {
  const clean = normalizeText(prompt, MAX_PROMPT_CHARS)
    .replace(/^(?:请|麻烦|帮我|帮忙|能不能|可以|我想|我要|能否|请帮我|please\s+|can you\s+|could you\s+)/i, '')
    .trim();
  if (!clean) return `建议 ${fallbackIndex}`;
  const firstClause = clean.split(/[，。！？；,.!?;:：]/)[0].trim() || clean;
  if (firstClause.length <= MAX_TITLE_CHARS) return firstClause;
  return firstClause.slice(0, MAX_TITLE_CHARS - 1).trimEnd() + '…';
}

export function detectConversationLanguage(turns = [], preferred = 'auto') {
  if (preferred === 'zh-CN' || preferred === 'en') return preferred;
  const sample = turns
    .map(t => `${t?.user || ''} ${t?.assistant || ''}`)
    .join(' ');
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjk >= 4 ? 'zh-CN' : 'en';
}

export function buildConversationSummary(turns = []) {
  const list = Array.isArray(turns) ? turns.slice(-3) : [];
  const blocks = [];
  for (const t of list) {
    const user = normalizeText(t?.user, MAX_TURN_SNIPPET);
    const assistant = normalizeText(t?.assistant, MAX_TURN_SNIPPET);
    if (user) blocks.push(`User: ${user}`);
    if (assistant) blocks.push(`Assistant: ${assistant}`);
  }
  return blocks.join('\n').trim();
}

export function buildCardsPrompt({
  summary = '',
  language = 'zh-CN',
  count = 3,
  excludeTexts = []
} = {}) {
  const isZh = language === 'zh-CN';
  const excludes = (Array.isArray(excludeTexts) ? excludeTexts : [])
    .map(t => normalizeText(t, 120))
    .filter(Boolean)
    .slice(0, 6);

  const systemPrompt = isZh
    ? [
        '你是一个对话追问建议助手。根据最近的对话上下文，站在用户第一人称视角，给出 3 个方向各不相同的下一步追问或操作建议。',
        '严格输出 JSON 数组，不要输出任何 Markdown 代码块或多余解释。',
        '数组每项格式：{"title":"简短标题(4-12字)","prompt":"可直接发送给助手的完整自然语句"}。',
        '3 个建议必须彼此方向明显不同（例如：推进执行 / 排查验证 / 对比替代方案），禁止重复或同义改写。'
      ].join('\n')
    : [
        'You suggest distinct next follow-up messages from the user perspective based on the latest conversation turns.',
        'Output ONLY a strict JSON array with no markdown fences or extra prose.',
        'Each item must have shape: {"title":"short concise label (2-5 words)","prompt":"complete natural message the user can send"}.',
        'All suggestions must explore meaningfully different angles (e.g., execute next step / verify edge case / explore alternative) with zero duplicates.'
      ].join('\n');

  const lines = [
    `Generate ${count} distinct follow-up suggestion cards in ${isZh ? 'Simplified Chinese' : 'English'}.`,
    'Recent conversation:',
    summary
  ];
  if (excludes.length) {
    lines.push(
      'Do NOT repeat or closely paraphrase any of these existing/previous suggestions:',
      ...excludes.map(e => `- ${e}`)
    );
  }
  return { systemPrompt, userPrompt: lines.join('\n\n') };
}

function stripCodeFences(raw) {
  const s = String(raw || '').trim();
  const fenced = s.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return fenced ? fenced[1].trim() : s;
}

export function parseFollowupCards(rawText, {
  maxCards = 3,
  excludeTexts = [],
  secret = ''
} = {}) {
  const cleanedRaw = stripCodeFences(redactSecret(rawText, secret));
  const candidates = [];

  const pushCandidate = item => {
    if (!item) return;
    if (typeof item === 'string') {
      const prompt = normalizeText(item, MAX_PROMPT_CHARS);
      if (prompt) candidates.push({ title: deriveShortTitle(prompt, candidates.length + 1), prompt });
      return;
    }
    if (typeof item === 'object') {
      const prompt = normalizeText(item.prompt || item.text || item.message || item.suggestion || item.title, MAX_PROMPT_CHARS);
      if (!prompt) return;
      const title = normalizeText(item.title || item.label || item.shortTitle || '', MAX_TITLE_CHARS) || deriveShortTitle(prompt, candidates.length + 1);
      candidates.push({ title, prompt });
    }
  };

  // 1. Try JSON array or object with suggestions/cards/items
  let parsed = null;
  try {
    parsed = JSON.parse(cleanedRaw);
  } catch {
    const startArr = cleanedRaw.indexOf('[');
    const endArr = cleanedRaw.lastIndexOf(']');
    if (startArr !== -1 && endArr > startArr) {
      try {
        parsed = JSON.parse(cleanedRaw.slice(startArr, endArr + 1));
      } catch {}
    }
    if (!parsed) {
      const startObj = cleanedRaw.indexOf('{');
      const endObj = cleanedRaw.lastIndexOf('}');
      if (startObj !== -1 && endObj > startObj) {
        try {
          parsed = JSON.parse(cleanedRaw.slice(startObj, endObj + 1));
        } catch {}
      }
    }
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushCandidate(item);
  } else if (parsed && typeof parsed === 'object') {
    const arr = parsed.suggestions || parsed.cards || parsed.items || parsed.followups;
    if (Array.isArray(arr)) {
      for (const item of arr) pushCandidate(item);
    }
  }

  // 2. Fallback: numbered or bulleted lines
  if (!candidates.length) {
    const lines = cleanedRaw.split(/\r?\n/);
    for (const line of lines) {
      const m = line.trim().match(/^(?:[-*•]|\d+[.)、])\s*(.+)$/);
      if (!m) continue;
      const body = m[1].trim();
      const split = body.match(/^([^:：]{2,18})[:：]\s*(.{4,})$/);
      if (split) {
        pushCandidate({ title: split[1], prompt: split[2] });
      } else {
        pushCandidate(body);
      }
    }
  }

  // 3. Deduplicate against excluded texts and against each other
  const excludes = (Array.isArray(excludeTexts) ? excludeTexts : []).filter(Boolean);
  const result = [];
  for (const card of candidates) {
    if (excludes.some(ex => isNearDuplicate(card.prompt, ex))) continue;
    if (result.some(r => isNearDuplicate(r.prompt, card.prompt))) continue;
    result.push(card);
    if (result.length >= maxCards) break;
  }

  // If exclusion filtered everything out on a tiny model response, fall back to distinct self-deduped cards
  if (!result.length && candidates.length) {
    for (const card of candidates) {
      if (result.some(r => isNearDuplicate(r.prompt, card.prompt))) continue;
      result.push(card);
      if (result.length >= maxCards) break;
    }
  }

  return result;
}

export function createCardsGenerator({
  maxCache = 64,
  complete = completeText
} = {}) {
  const limit = Math.max(4, Number(maxCache) || 64);
  const cache = new Map();
  const inFlight = new Map();

  function makeKey({ conversationId, turnId, protocol, baseUrl, model, language, summaryHash, maxCards }) {
    return createHash('sha256')
      .update(JSON.stringify([conversationId, turnId, protocol, baseUrl, model, language, summaryHash, maxCards]))
      .digest('hex');
  }

  function setCache(key, value) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  async function generate({
    conversationId = '',
    turnId = '',
    turns = [],
    excludeTexts = [],
    force = false,
    config = {},
    apiKey = '',
    signal
  } = {}) {
    const summary = buildConversationSummary(turns);
    if (!summary) {
      return { ok: false, code: 'empty-context', error: 'No conversation turns available' };
    }
    const language = detectConversationLanguage(turns, config.language || 'auto');
    const maxCards = Math.min(4, Math.max(1, Number(config.maxCards) || 3));
    const summaryHash = createHash('sha256').update(summary).digest('hex');
    const key = makeKey({
      conversationId: String(conversationId || ''),
      turnId: String(turnId || ''),
      protocol: config.protocol || 'openai',
      baseUrl: config.baseUrl || '',
      model: config.model || '',
      language,
      summaryHash,
      maxCards
    });

    if (force) {
      cache.delete(key);
      inFlight.get(key)?.controller.abort();
      inFlight.delete(key);
    } else if (cache.has(key)) {
      const cached = cache.get(key);
      cache.delete(key);
      cache.set(key, cached);
      return { ok: true, cached: true, language, suggestions: cached.suggestions };
    } else if (inFlight.has(key)) {
      return inFlight.get(key).promise;
    }

    const controller = new AbortController();
    const onParentAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) return { ok: false, code: 'aborted', error: 'Request aborted' };
      signal.addEventListener('abort', onParentAbort, { once: true });
    }

    const { systemPrompt, userPrompt } = buildCardsPrompt({
      summary,
      language,
      count: maxCards,
      excludeTexts
    });

    const promise = (async () => {
      try {
        const res = await complete({
          protocol: config.protocol || 'openai',
          baseUrl: config.baseUrl || '',
          model: config.model || '',
          apiKey,
          systemPrompt,
          userPrompt,
          maxTokens: 768,
          temperature: force ? 0.65 : 0.45,
          timeoutMs: config.timeoutMs || 15000,
          signal: controller.signal
        });
        if (!res.ok) return res;
        const suggestions = parseFollowupCards(res.text, {
          maxCards,
          excludeTexts,
          secret: apiKey
        });
        if (!suggestions.length) {
          return { ok: false, code: 'parse-empty', error: 'No valid follow-up suggestions parsed' };
        }
        setCache(key, { suggestions, atMs: Date.now() });
        return { ok: true, cached: false, language, suggestions };
      } finally {
        if (inFlight.get(key)?.controller === controller) {
          inFlight.delete(key);
        }
        if (signal) signal.removeEventListener('abort', onParentAbort);
      }
    })();

    inFlight.set(key, { controller, promise });
    return promise;
  }

  return {
    generate,
    clear() {
      cache.clear();
      for (const entry of inFlight.values()) entry.controller.abort();
      inFlight.clear();
    },
    stats() {
      return { cached: cache.size, inFlight: inFlight.size };
    }
  };
}
