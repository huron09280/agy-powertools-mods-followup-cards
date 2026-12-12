import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardsPrompt,
  buildConversationSummary,
  createCardsGenerator,
  detectConversationLanguage,
  parseFollowupCards
} from '../lib/cards-generator.mjs';

test('parseFollowupCards parses JSON array, deduplicates excludes and near-duplicates, and redacts secrets', () => {
  const raw = '```json\n' + JSON.stringify([
    { title: '确认连接', prompt: '请帮我确认当前连接状态' },
    { title: '重复项', prompt: '请帮我确认当前连接状态！' },
    { title: '撞Tab项', prompt: '继续测试手机端访问' },
    { title: '检查日志', prompt: '查看一下最近报错日志里含 sk-secret1234567890 的原因' },
    { title: '备用方案', prompt: '帮我准备一套降级备用方案' }
  ]) + '\n```';

  const cards = parseFollowupCards(raw, {
    maxCards: 3,
    excludeTexts: ['继续测试手机端访问'],
    secret: 'sk-secret1234567890'
  });

  assert.equal(cards.length, 3);
  assert.equal(cards[0].title, '确认连接');
  assert.equal(cards[1].title, '检查日志');
  assert.ok(!cards[1].prompt.includes('sk-secret1234567890'));
  assert.ok(cards[1].prompt.includes('[REDACTED]'));
  assert.equal(cards[2].title, '备用方案');
});

test('parseFollowupCards falls back to numbered lines when model omits JSON', () => {
  const raw = [
    '1. 补充单测：为新增的配置校验逻辑补全边界单元测试',
    '2. 压测验证：用真实接口跑一轮超时与重试验证',
    '3. 更新文档：在 README 中补充环境变量配置示例'
  ].join('\n');

  const cards = parseFollowupCards(raw, { maxCards: 3 });
  assert.equal(cards.length, 3);
  assert.equal(cards[0].title, '补充单测');
  assert.match(cards[0].prompt, /边界单元测试/);
  assert.equal(cards[2].title, '更新文档');
});

test('detectConversationLanguage detects Chinese and English and respects explicit override', () => {
  assert.equal(detectConversationLanguage([{ user: '帮我看一下这个报错原因', assistant: '好的' }], 'auto'), 'zh-CN');
  assert.equal(detectConversationLanguage([{ user: 'Check this stack trace', assistant: 'Sure' }], 'auto'), 'en');
  assert.equal(detectConversationLanguage([{ user: '帮我看一下', assistant: '好的' }], 'en'), 'en');
});

test('buildCardsPrompt includes excludeTexts when provided', () => {
  const { userPrompt } = buildCardsPrompt({
    summary: 'User: hi\nAssistant: hello',
    language: 'en',
    count: 3,
    excludeTexts: ['Run npm test now']
  });
  assert.match(userPrompt, /Run npm test now/);
});

test('createCardsGenerator caches results per turn and bypasses cache on force refresh', async () => {
  let calls = 0;
  const gen = createCardsGenerator({
    async complete({ temperature }) {
      calls++;
      return {
        ok: true,
        text: JSON.stringify([
          { title: `Step ${calls}A`, prompt: `Run step ${calls}A with temp ${temperature}` },
          { title: `Step ${calls}B`, prompt: `Inspect step ${calls}B details` },
          { title: `Step ${calls}C`, prompt: `Compare alternative ${calls}C` }
        ])
      };
    }
  });

  const args = {
    conversationId: 'conv-1',
    turnId: 't-1',
    turns: [{ user: 'Fix build', assistant: 'Done fixing build.' }],
    config: { protocol: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm1', language: 'en' },
    apiKey: 'sk-test-1234567890'
  };

  const first = await gen.generate(args);
  assert.equal(first.ok, true);
  assert.equal(first.cached, false);
  assert.equal(calls, 1);

  const second = await gen.generate(args);
  assert.equal(second.ok, true);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);

  const forced = await gen.generate({ ...args, force: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.cached, false);
  assert.equal(calls, 2);
  assert.notEqual(forced.suggestions[0].title, first.suggestions[0].title);
});

test('buildConversationSummary strips code blocks and preserves closing tail of long replies', () => {
  const longCode = '```js\n' + 'const x = 1;\n'.repeat(200) + '```';
  const filler = '中间分析细节。'.repeat(250);
  const closing = '最后请确认：选方案 A 还是方案 B？';
  const summary = buildConversationSummary([
    { user: '帮我优化接口缓存', assistant: `开头结论\n${longCode}\n${filler}\n${closing}` }
  ], { maxChars: 600 });

  assert.ok(summary.includes('[code block]'), 'fenced code should collapse to [code block]');
  assert.ok(summary.includes(closing), 'closing question at the tail must be preserved');
});

test('parseFollowupCards strips leading <think> reasoning tags before JSON', () => {
  const raw = '<think>分析用户下一步最可能想做的三件事...</think>\n' + JSON.stringify([
    { title: '执行方案A', prompt: '按方案 A 直接改吧' },
    { title: '看方案B差异', prompt: '先对比一下方案 B 的改动量' },
    { title: '暂不修改', prompt: '先不动代码，帮我记到待办里' }
  ]);
  const cards = parseFollowupCards(raw, { maxCards: 3 });
  assert.equal(cards.length, 3);
  assert.equal(cards[0].title, '执行方案A');
});
