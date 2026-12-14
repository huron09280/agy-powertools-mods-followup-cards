import { createHash } from 'node:crypto';
import { completeText, redactSecret } from './ai-client.mjs';

const MAX_PROMPT_CHARS = 120;
const MAX_TITLE_CHARS = 14;
const DEFAULT_CONTEXT_BUDGET = 2600;

const FENCED_BLOCK_RE = /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;
const TOOL_XML_BLOCK_RE = /<(?:tool_call|tool_use|tool_result|tool_output|function_call|function_response|antml:invoke|antml:function_calls)[^>]*>[\s\S]*?<\/(?:tool_call|tool_use|tool_result|tool_output|function_call|function_response|antml:invoke|antml:function_calls)>/gi;
const TOOL_LOG_LINE_RE = /^[ \t]*(?:\[(?:tool|stdout|stderr|command|exec|debug|trace)[^\]]*\]|Command exited with code \d+|Command output:|Exit code:\s*\d+|\$\s+\S+.*|at\s+\S+\s+\([^)]+:\d+:\d+\))[^\n]*$/gim;
const REASONING_BLOCK_RE = /<(think|thought)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi;
const UNCLOSED_LEADING_REASONING_RE = /^\s*<(?:think|thought)(?:\s[^>]*)?>[\s\S]*$/i;

export function normalizeText(raw, maxLen = MAX_PROMPT_CHARS) {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^["'`「『【\[]+|["'`」』】\]]+$/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen).trim() : cleaned;
}

export function stripCodeAndToolNoise(raw, secret = '') {
  if (typeof raw !== 'string') return '';
  let text = redactSecret(raw, secret).replace(/\r\n?/g, '\n');
  text = text.replace(FENCED_BLOCK_RE, '$1[code block]');
  text = text.replace(TOOL_XML_BLOCK_RE, ' ');
  text = text.replace(TOOL_LOG_LINE_RE, ' ');
  text = text.replace(/(?:\[code block\]\s*){2,}/g, '[code block]\n');
  text = text.replace(/[ \t]{2,}/g, ' ');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function takeHead(text, limit) {
  if (limit <= 0 || !text) return '';
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return `${text.slice(0, limit - 3).trimEnd()}...`;
}

function takeTail(text, limit) {
  if (limit <= 0 || !text) return '';
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(-limit);
  return `...${text.slice(-(limit - 3)).trimStart()}`;
}

export function takeHeadAndTail(text, limit) {
  if (limit <= 0 || !text) return '';
  if (text.length <= limit) return text;
  if (limit < 320) return takeTail(text, limit);
  const sep = '\n...\n';
  const available = limit - sep.length;
  const headBudget = Math.min(280, Math.floor(available * 0.28));
  const tailBudget = Math.max(0, available - headBudget);
  return `${text.slice(0, headBudget).trimEnd()}${sep}${text.slice(-tailBudget).trimStart()}`;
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
    .replace(/^(?:请|麻烦|帮我|帮忙|能不能|可以|我想|我要|能否|请帮我|顺便|顺手|现在|直接|please\s+|can you\s+|could you\s+)/i, '')
    .trim();
  if (!clean) return `建议 ${fallbackIndex}`;
  const firstClause = clean.split(/[，。！？；,.!?;:：]/)[0].trim() || clean;
  if (firstClause.length <= MAX_TITLE_CHARS) return firstClause;
  return firstClause.slice(0, MAX_TITLE_CHARS - 1).trimEnd() + '…';
}

export function detectConversationLanguage(turns = [], preferred = 'auto') {
  if (preferred === 'zh-CN' || preferred === 'en') return preferred;
  const list = Array.isArray(turns) ? turns : [];
  // Prioritize the user's own latest message language first
  const userSample = list.map(t => String(t?.user || '')).join(' ');
  const userCjk = (userSample.match(/[\u4e00-\u9fff]/g) || []).length;
  if (userCjk >= 2) return 'zh-CN';
  const fullSample = list.map(t => `${t?.user || ''} ${t?.assistant || ''}`).join(' ');
  const totalCjk = (fullSample.match(/[\u4e00-\u9fff]/g) || []).length;
  return totalCjk >= 4 ? 'zh-CN' : 'en';
}

function formatTurnPair(pair, userBudget, assistantBudget) {
  const lines = [];
  if (pair.user && userBudget > 0) {
    lines.push(`User: ${takeHead(pair.user, userBudget)}`);
  }
  if (pair.assistant && assistantBudget > 0) {
    lines.push(`Assistant: ${takeHeadAndTail(pair.assistant, assistantBudget)}`);
  }
  return lines.join('\n');
}

export function buildConversationSummary(turns = [], { maxChars = DEFAULT_CONTEXT_BUDGET, secret = '' } = {}) {
  const budget = Math.max(200, Math.floor(Number(maxChars) || DEFAULT_CONTEXT_BUDGET));
  const list = (Array.isArray(turns) ? turns : [])
    .slice(-3)
    .map(t => ({
      user: stripCodeAndToolNoise(String(t?.user || ''), secret),
      assistant: stripCodeAndToolNoise(String(t?.assistant || ''), secret)
    }))
    .filter(t => t.user || t.assistant);

  if (!list.length) return '';

  const renderAll = pairs => pairs
    .map(p => [p.user ? `User: ${p.user}` : '', p.assistant ? `Assistant: ${p.assistant}` : ''].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n');

  const full = renderAll(list);
  if (full.length <= budget) return full;

  // Give the latest turn ~65% of budget (with head+72% tail on assistant reply),
  // and split the remaining ~35% across earlier turns to preserve user constraints.
  const latest = list[list.length - 1];
  const earlier = list.slice(0, -1);

  if (!earlier.length) {
    const userBudget = latest.user
      ? (latest.assistant ? Math.min(latest.user.length, Math.max(80, Math.floor(budget * 0.3))) : budget)
      : 0;
    const assistantBudget = Math.max(0, budget - userBudget - 20);
    return formatTurnPair(latest, userBudget, assistantBudget);
  }

  const earlierTotalBudget = Math.floor(budget * 0.34);
  const perEarlier = Math.floor(earlierTotalBudget / earlier.length);
  const latestBudget = budget - earlierTotalBudget - 4;

  const blocks = [];
  for (const pair of earlier) {
    const uBudget = Math.max(60, Math.floor(perEarlier * 0.48) - 6);
    const aBudget = Math.max(60, Math.floor(perEarlier * 0.52) - 12);
    const formatted = formatTurnPair(pair, uBudget, aBudget);
    if (formatted) blocks.push(formatted);
  }

  const latestUserBudget = latest.user
    ? (latest.assistant ? Math.min(latest.user.length, Math.max(90, Math.floor(latestBudget * 0.3))) : latestBudget)
    : 0;
  const latestAsstBudget = Math.max(120, latestBudget - latestUserBudget - 18);
  const latestFormatted = formatTurnPair(latest, latestUserBudget, latestAsstBudget);
  if (latestFormatted) blocks.push(latestFormatted);

  const combined = blocks.join('\n\n').trim();
  return combined.length <= budget ? combined : takeTail(combined, budget);
}

export function buildCardsPrompt({
  summary = '',
  language = 'zh-CN',
  count = 3,
  excludeTexts = [],
  firstUserGoal = '',
  goalDriven = false
} = {}) {
  const isZh = language === 'zh-CN';
  const excludes = (Array.isArray(excludeTexts) ? excludeTexts : [])
    .map(t => normalizeText(t, 120))
    .filter(Boolean)
    .slice(0, 6);
  const cleanFirstGoal = normalizeText(firstUserGoal, 280);

  if (goalDriven) {
    const systemPrompt = isZh
      ? [
          '你是一个目标驱动的对话意图预测器。请先快速理解用户当前真正想达成的目标与卡点，再反推用户最可能顺手发出的下一步消息。',
          `请严格输出一个 JSON 对象（不要 Markdown 代码块、思考过程或任何多余文字），格式：{"goal":"当前对话真正想达成的目标(<=24字)","problem":"此刻做到哪一步或卡在什么问题(<=24字)","suggestions":[{"title":"简短标签(4-9字)","prompt":"用户直接发送的简短自然口语(8-40字)"}]}`,
          `suggestions 必须严格包含 ${count} 条建议。`,
          '核心准确率规则：',
          '1. 结合初始诉求与最近对话判断真实目标：若用户中途明显切换了新话题，以最新话题的目标为准，不要死守旧话题；若仍在同一主线，则紧扣尚未闭环的终极目标。',
          '2. 若助手回复末尾刚给出明确选项（如 1/2/3、方案 A/B）或待确认问题，优先直接映射到这些真实选项。',
          '3. 严格遵守前面轮次用户提出的偏好、纠正和明确否决过的方向。',
          '4. 若当前步骤刚顺利完成且未出现报错，严禁凭空编造或假设“改完还是慢 / 还是报错 / 排查失败”等未发生的问题，也不重复已经做完的步骤。',
          '5. 站在用户第一人称视角，保持真人打字的简短口语风格，禁止书面官话；按最可能点击排序，各条意图明显不同且互不重复。'
        ].join('\n')
      : [
          'You are a goal-driven follow-up intent predictor. First synthesize the user\'s true current goal and active state, then predict the most likely next messages they will send.',
          `Output ONLY a strict JSON object (no markdown fences, reasoning tags, or extra prose): {"goal":"current overarching goal (<=14 words)","problem":"current step or blocker (<=14 words)","suggestions":[{"title":"concise 2-5 word label","prompt":"short natural user message under 90 chars"}]}`,
          `suggestions must contain exactly ${count} distinct items.`,
          'Accuracy rules:',
          '1. Combine the initial user request with recent turns: if the user clearly pivoted to a new topic, anchor on the new topic\'s goal; otherwise stay anchored on the unclosed overarching goal.',
          '2. If the assistant just offered explicit options (e.g. Option 1/2/3 or A/B) or an open question, map cards directly to those real choices.',
          '3. Respect all user corrections, preferences, and negative constraints from earlier turns.',
          '4. If the latest step succeeded cleanly with no errors mentioned, NEVER invent or assume unmentioned failures ("still slow", "still broken", "troubleshoot failure"), and never repeat completed steps.',
          '5. Match the user\'s concise conversational tone, rank by likelihood, and keep every suggestion distinct with zero boilerplate.'
        ].join('\n');

    const lines = [
      `Synthesize goal/problem and predict ${count} high-probability, distinct next user messages in ${isZh ? 'Simplified Chinese' : 'English'}.`,
      ...(cleanFirstGoal ? [`Initial user request (overarching goal unless topic pivoted):\n${cleanFirstGoal}`] : []),
      'Recent conversation context (latest turn is most important):',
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

  const systemPrompt = isZh
    ? [
        '你是一个贴身对话意图预测器，负责预测用户此刻最可能顺手发出的下一条消息。',
        `请严格输出包含 ${count} 条建议的 JSON 数组，不要输出 Markdown 代码块、思考过程或任何多余文字。`,
        '数组每项格式：{"title":"简短标签(4-10字)","prompt":"用户直接发送的自然口语(10-45字)"}。',
        '核心准确率规则：',
        '1. 强锚定最新一轮对话，尤其是助手回复末尾提出的待确认问题、选项列表（如 1/2/3、方案 A/B）或具体下一步。',
        '2. 如果助手刚明确给出了多个选项或决策分支，优先把建议直接对应到这些真实选项，不要无视选项另起炉灶。',
        '3. 严格遵守用户在前面轮次提出的偏好、纠正和明确否决过的方向。',
        '4. 如果任务刚刚顺利完成且未出现报错，严禁凭空编造“排查失败 / 修复报错 / 换更稳方案”等未发生的问题；应给出顺理成章的下一步动作、效果核对或针对刚提到细节的具体微调。',
        '5. 站在用户第一人称视角，贴合用户原本的简洁口吻，禁止官话套话、禁止空泛模板；按最可能点击的顺序排列，3 条之间意图明显不同且互不重复。'
      ].join('\n')
    : [
        'You predict the most likely next follow-up messages the user will actually send in this assistant chat.',
        `Output ONLY a strict JSON array of ${count} items with no markdown fences, reasoning tags, or extra prose.`,
        'Each item must have shape: {"title":"concise 2-5 word label","prompt":"short natural user message under 90 chars"}.',
        'Accuracy rules:',
        '1. Anchor primarily on the latest turn, especially any open question, explicit options/choices, pending confirmation, or concrete next step at the end of the assistant reply.',
        '2. If the assistant just offered explicit options (e.g. Option 1/2/3 or A/B), map cards directly to those real choices instead of inventing unrelated tasks.',
        '3. Respect all user corrections, preferences, and negative constraints from earlier turns.',
        '4. If the latest turn resolved cleanly with no errors mentioned, NEVER invent unmentioned bugs, failures, or generic "switch to safer alternative" prompts; predict natural next steps, concrete verifications, or refinements grounded in what was just discussed.',
        '5. Match the user\'s concise conversational tone, rank by likelihood, and ensure all items are distinct with zero boilerplate.'
      ].join('\n');

  const lines = [
    `Predict ${count} high-probability, distinct next user messages in ${isZh ? 'Simplified Chinese' : 'English'}.`,
    'Conversation context (latest turn is most important):',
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
  const s = String(raw || '')
    .replace(REASONING_BLOCK_RE, '')
    .replace(UNCLOSED_LEADING_REASONING_RE, '')
    .trim();
  const fenced = s.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return fenced ? fenced[1].trim() : s;
}

export function parseFollowupResponse(rawText, {
  maxCards = 3,
  excludeTexts = [],
  secret = ''
} = {}) {
  const cleanedRaw = stripCodeFences(redactSecret(rawText, secret));
  const candidates = [];
  let goal = '';
  let problem = '';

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

  // 1. Try JSON object or array
  let parsed = null;
  try {
    parsed = JSON.parse(cleanedRaw);
  } catch {
    const startObj = cleanedRaw.indexOf('{');
    const endObj = cleanedRaw.lastIndexOf('}');
    const startArr = cleanedRaw.indexOf('[');
    const endArr = cleanedRaw.lastIndexOf(']');
    const tryObjFirst = startObj !== -1 && endObj > startObj && (startArr === -1 || startObj < startArr);
    const order = tryObjFirst
      ? [[startObj, endObj], [startArr, endArr]]
      : [[startArr, endArr], [startObj, endObj]];
    for (const [s, e] of order) {
      if (s === -1 || e <= s) continue;
      try {
        parsed = JSON.parse(cleanedRaw.slice(s, e + 1));
        break;
      } catch {}
    }
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) pushCandidate(item);
  } else if (parsed && typeof parsed === 'object') {
    if (typeof parsed.goal === 'string') goal = normalizeText(parsed.goal, 80);
    if (typeof parsed.problem === 'string') problem = normalizeText(parsed.problem, 80);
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

  return { goal, problem, suggestions: result };
}

export function parseFollowupCards(rawText, options = {}) {
  return parseFollowupResponse(rawText, options).suggestions;
}

export function createCardsGenerator({
  maxCache = 64,
  complete = completeText
} = {}) {
  const limit = Math.max(4, Number(maxCache) || 64);
  const cache = new Map();
  const inFlight = new Map();

  function makeKey({ conversationId, turnId, protocol, baseUrl, model, reasoningEffort, language, summaryHash, firstGoalHash, goalDriven, maxCards }) {
    return createHash('sha256')
      .update(JSON.stringify([conversationId, turnId, protocol, baseUrl, model, reasoningEffort, language, summaryHash, firstGoalHash, Boolean(goalDriven), maxCards]))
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
    firstUserGoal = '',
    totalTurns,
    excludeTexts = [],
    force = false,
    config = {},
    apiKey = '',
    signal
  } = {}) {
    const summary = buildConversationSummary(turns, { secret: apiKey });
    if (!summary) {
      return { ok: false, code: 'empty-context', error: 'No conversation turns available' };
    }
    const language = detectConversationLanguage(turns, config.language || 'auto');
    const maxCards = Math.min(4, Math.max(1, Number(config.maxCards) || 3));
    const cleanFirstGoal = stripCodeAndToolNoise(String(firstUserGoal || ''), apiKey).slice(0, 320);
    const normalizedTurns = Array.isArray(turns) ? turns.filter(t => t && (t.user || t.assistant)) : [];
    const earliestInWindow = String(normalizedTurns[0]?.user || '');
    const latestUser = String(normalizedTurns[normalizedTurns.length - 1]?.user || '');
    const turnCount = Number.isInteger(totalTurns) && totalTurns > 0 ? totalTurns : normalizedTurns.length;
    // Adaptive mode: 2+ turns use goal-driven synthesis; 1-turn chats stay on the fast direct path.
    const goalDriven = turnCount >= 2 || (Boolean(cleanFirstGoal) && Boolean(latestUser) && !isNearDuplicate(cleanFirstGoal, latestUser));
    const effectiveFirstGoal = goalDriven && cleanFirstGoal && (!earliestInWindow || !isNearDuplicate(cleanFirstGoal, earliestInWindow))
      ? cleanFirstGoal
      : '';
    const summaryHash = createHash('sha256').update(summary).digest('hex');
    const firstGoalHash = effectiveFirstGoal ? createHash('sha256').update(effectiveFirstGoal).digest('hex') : '';
    const key = makeKey({
      conversationId: String(conversationId || ''),
      turnId: String(turnId || ''),
      protocol: config.protocol || 'openai',
      baseUrl: config.baseUrl || '',
      model: config.model || '',
      reasoningEffort: config.reasoningEffort || '',
      language,
      summaryHash,
      firstGoalHash,
      goalDriven,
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
      return {
        ok: true,
        cached: true,
        language,
        mode: goalDriven ? 'goal-driven' : 'direct',
        ...(cached.goal ? { goal: cached.goal } : {}),
        ...(cached.problem ? { problem: cached.problem } : {}),
        suggestions: cached.suggestions
      };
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
      excludeTexts,
      firstUserGoal: effectiveFirstGoal,
      goalDriven
    });

    const promise = (async () => {
      try {
        const res = await complete({
          protocol: config.protocol || 'openai',
          baseUrl: config.baseUrl || '',
          model: config.model || '',
          reasoningEffort: config.reasoningEffort || '',
          apiKey,
          systemPrompt,
          userPrompt,
          maxTokens: 768,
          temperature: force ? 0.55 : 0.25,
          timeoutMs: config.timeoutMs || 15000,
          signal: controller.signal
        });
        if (!res.ok) return res;
        const parsed = parseFollowupResponse(res.text, {
          maxCards,
          excludeTexts,
          secret: apiKey
        });
        if (!parsed.suggestions.length) {
          return { ok: false, code: 'parse-empty', error: 'No valid follow-up suggestions parsed' };
        }
        setCache(key, {
          suggestions: parsed.suggestions,
          goal: parsed.goal,
          problem: parsed.problem,
          atMs: Date.now()
        });
        return {
          ok: true,
          cached: false,
          language,
          mode: goalDriven ? 'goal-driven' : 'direct',
          ...(parsed.goal ? { goal: parsed.goal } : {}),
          ...(parsed.problem ? { problem: parsed.problem } : {}),
          suggestions: parsed.suggestions
        };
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
