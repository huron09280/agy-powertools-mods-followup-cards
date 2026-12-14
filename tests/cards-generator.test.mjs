import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardsPrompt,
  buildConversationSummary,
  createCardsGenerator,
  detectConversationLanguage,
  parseFollowupCards,
  parseFollowupResponse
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

test('parseFollowupResponse parses goal-driven JSON object with goal, problem, and suggestions', () => {
  const raw = '<think>先归纳目标</think>\n```json\n' + JSON.stringify({
    goal: '拿到各门店毛利率汇总表',
    problem: '刚修完空行报错，尚未导出总表',
    suggestions: [
      { title: '继续生成总表', prompt: '继续跑汇总脚本把毛利率总表生成出来' },
      { title: '检查输出文件', prompt: '先检查一下刚刚修复后的中间文件有没有异常' },
      { title: '按老板模板排版', prompt: '顺便把汇总表按发给老板的格式调整一下' }
    ]
  }) + '\n```';

  const parsed = parseFollowupResponse(raw, { maxCards: 3 });
  assert.equal(parsed.goal, '拿到各门店毛利率汇总表');
  assert.equal(parsed.problem, '刚修完空行报错，尚未导出总表');
  assert.equal(parsed.suggestions.length, 3);
  assert.equal(parsed.suggestions[0].title, '继续生成总表');
});

test('createCardsGenerator adaptively routes 1-turn to direct mode and multi-turn to goal-driven mode', async () => {
  const seenPrompts = [];
  const gen = createCardsGenerator({
    async complete({ systemPrompt, userPrompt }) {
      seenPrompts.push({ systemPrompt, userPrompt });
      const isGoalDriven = systemPrompt.includes('"goal"');
      if (isGoalDriven) {
        return {
          ok: true,
          text: JSON.stringify({
            goal: '发布 v1.0.9 并验证生效',
            problem: '单测已通过，待本地重装和发版',
            suggestions: [
              { title: '重装并热重载', prompt: '现在帮我重装到本机并确认热重载日志' },
              { title: '推送打标签', prompt: '直接提交代码并发布 v1.0.9 Release' },
              { title: '先看改动清单', prompt: '发版前先给我看一下这次改了哪些文件' }
            ]
          })
        };
      }
      return {
        ok: true,
        text: JSON.stringify([
          { title: '停用旧插件', prompt: '直接把旧插件关掉吧' },
          { title: '只关冲突项', prompt: '保留旧插件，只关闭冲突开关' },
          { title: '看冲突明细', prompt: '先列一下具体有哪些功能冲突' }
        ])
      };
    }
  });

  const cfg = { protocol: 'openai', baseUrl: 'http://127.0.0.1:3425/v1', model: 'm1', language: 'zh-CN' };

  // 1-turn chat -> fast direct mode
  const single = await gen.generate({
    conversationId: 'conv-single',
    turnId: 't-1',
    turns: [{ user: '这两个插件有冲突吗？', assistant: '有两处重复，建议停用旧插件或只关冲突开关。' }],
    firstUserGoal: '这两个插件有冲突吗？',
    totalTurns: 1,
    config: cfg,
    apiKey: ''
  });
  assert.equal(single.ok, true);
  assert.equal(single.mode, 'direct');
  assert.equal(single.suggestions.length, 3);
  assert.equal(seenPrompts[0].systemPrompt.includes('"goal"'), false);

  // Multi-turn chat -> goal-driven mode with distinct firstUserGoal forwarded
  const multiArgs = {
    conversationId: 'conv-multi',
    turnId: 't-4',
    turns: [
      { user: '先修一下单测', assistant: '已修完并全部通过。' },
      { user: '版本号改好了吗', assistant: '版本号已经全部升级到 1.0.9。' }
    ],
    firstUserGoal: '帮我升级插件到 v1.0.9 并发布热重载生效',
    totalTurns: 4,
    config: cfg,
    apiKey: ''
  };
  const multi = await gen.generate(multiArgs);
  assert.equal(multi.ok, true);
  assert.equal(multi.cached, false);
  assert.equal(multi.mode, 'goal-driven');
  assert.equal(multi.goal, '发布 v1.0.9 并验证生效');
  assert.equal(multi.problem, '单测已通过，待本地重装和发版');
  assert.match(seenPrompts[1].userPrompt, /帮我升级插件到 v1\.0\.9 并发布热重载生效/);

  // Cached hit preserves goal/problem/mode
  const cachedMulti = await gen.generate(multiArgs);
  assert.equal(cachedMulti.ok, true);
  assert.equal(cachedMulti.cached, true);
  assert.equal(cachedMulti.mode, 'goal-driven');
  assert.equal(cachedMulti.goal, '发布 v1.0.9 并验证生效');
  assert.equal(seenPrompts.length, 2);

  // Different firstUserGoal busts cache key
  const changedGoal = await gen.generate({
    ...multiArgs,
    firstUserGoal: '另外先整理一份中英文更新日志'
  });
  assert.equal(changedGoal.ok, true);
  assert.equal(changedGoal.cached, false);
  assert.equal(seenPrompts.length, 3);
});
