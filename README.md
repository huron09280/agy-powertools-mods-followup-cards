# agy-powertools-mods-followup-cards

[简体中文](README.md) | [English](README_EN.md)

为 **Antigravity 2.0** 与 **Agy Powertools** 打造的独立社区伴生插件：在每轮助手回复底部展示 **3 枚原生无边框追问建议卡片**，悬停展示左对齐无边框完整语句浮窗，点击直接填入输入框并与 Powertools 自带的输入框 `[Tab]` 意图预测和平共存。

## 功能特性

- **原生质感追问卡片**：在最新回复操作/元数据栏正下方渲染 3 枚轻量化无边框胶囊（未悬停偏灰、悬停加深）以及换一组刷新按钮 `↻`。
- **左对齐无边框悬停浮窗**：鼠标悬停或键盘聚焦任意卡片时，在按钮上方弹出与该按钮左对齐的无边框浮窗展示完整追问内容；滚轮、按键或离开时自动收起。
- **点击填入与平滑切换**：点击卡片即直接写入 Antigravity 输入框（支持 Lexical 编辑器），再次点击其他卡片可平滑替换。
- **自动与 `[Tab]` 意图预测去重**：只读检测页面可见的 Powertools `[Tab]` 预测文本并传入排除列表，避免 3 张卡片与输入框建议重复。
- **两种触发模式可选**：
  - `on-reply-complete`（默认推荐）：仅在一轮回复结束时自动生成，并支持手动点 `↻` 换一组，不主动消耗历史对话 Token；
  - `on-visit`（可选）：切入无缓存历史会话停留 0.35 秒后自动生成。
- **独立 Sidecar 设置面板**：
  - 仿 Agy Powertools 三栏选择器（供应商 / 模型搜索与列表 / 思考级别），支持自动从接口拉取 `/models` 并识别 OpenAI Chat Completions、OpenAI Responses、Anthropic、Gemini 四种协议以及单模型原生端点与思考级别；
  - 工具栏提供「一键测延迟」批量测速（受控并发、行内实时显示排队 / 测速中 / 耗时分色 / 超时 / 失败状态，支持随时停止）；
  - 支持自定义请求超时（15s–120s，默认 45s），可只读从 Powertools `ai-providers.json` 预填接口地址与模型名，并支持直接配置（权限 `0600`）或通过环境变量隔离提供 API Key。

## 安装

需要 Node.js 22.13+（或已安装 Antigravity 自带运行环境），并开启本地调试端口（已安装 Agy Powertools 时自动具备）。

```bash
git clone https://github.com/huron09280/agy-powertools-mods-followup-cards.git
cd agy-powertools-mods-followup-cards
sh install.sh
```

Windows PowerShell：

```powershell
git clone https://github.com/huron09280/agy-powertools-mods-followup-cards.git
cd agy-powertools-mods-followup-cards
.\install.ps1
```

安装完成后，**完全退出并重新打开 Antigravity**，然后在右侧辅助面板打开 **Follow-up Cards** 配置你的模型与 API Key（或指定环境变量名如 `OPENAI_API_KEY`），点击 **Test Connection** 校验后保存即可。

## 运行时范围与安全披露

本插件严格遵循 [Agy Powertools 伴生插件开发指南](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)：

- **并排共存，零修改本体**：安装于 `~/.gemini/config/plugins/agy-powertools-mods-followup-cards/`，**不修改** `agy-powertools/`、`app.asar` 或任何 Antigravity 客户端二进制文件。
- **本地读写路径**：
  - 写入插件自身目录 `~/.gemini/config/plugins/agy-powertools-mods-followup-cards/` 与 `~/.gemini/config/config.json` 中仅本插件的启用项；
  - 写入私有配置 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-followup-cards/config.json`（权限 `0600`）；
  - 可选**只读**读取 `~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json` 的非敏感供应商元数据（接口地址、协议、模型名），以及在用户开启「自动跟随 Powertools 意图预测模型」时只读读取 `agy-powertools/settings.json` 中的模型选择字段（`betaAiPredictModel` / `betaAiModel` / `betaAiPredictEffort`），**绝不读取或访问 Powertools 存放在系统钥匙串中的 API Key 或 OAuth 凭据**；
  - 只读读取 Antigravity 的 `DevToolsActivePort` 以通过本地回环 CDP 挂载卡片界面。
- **组件注册**：仅注册 1 个独立 Sidecar（`sidecars/followup-cards`），不注册 MCP Server，不注册 Hook。
- **外网请求**：仅在生成追问建议、拉取模型列表（`/models`）或执行连接 / 延迟测试时向**用户自行配置的模型 API 端点**发送 HTTPS/HTTP 请求；零遥测、零静默远程下载。
- **前端安全**：全量使用安全 DOM API（`createElement` / `textContent`），零 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval`，所有样式与全局变量均采用 `.ptmod-followup-*` / `__ptmodFollowup*` 独立前缀。

## 卸载

```bash
sh uninstall.sh
# 如需同时删除本插件的私有配置文件：
sh uninstall.sh --purge-data
```

Windows PowerShell：

```powershell
.\uninstall.ps1
# 或同时清理配置数据：
.\uninstall.ps1 -PurgeData
```

## 开发与测试

```bash
npm test
```

## License

[MIT](LICENSE)
