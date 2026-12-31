# agy-powertools-mods-followup-cards

[简体中文](README.md) | [English](README_EN.md)

An independently maintained **Companion Mod** for **Antigravity 2.0** and **Agy Powertools**: displays **3 native-styled borderless follow-up suggestion cards** directly below each assistant reply, with left-aligned borderless hover previews and click-to-fill composer insertion.

## Features

- **Native-styled follow-up chips**: Renders 3 borderless chips directly beneath the latest reply action/meta footer row (muted preview text until hover, darkening on hover) plus a `↻` refresh button.
- **Left-aligned borderless hover popover**: Hovering or focusing any chip previews the complete follow-up prompt aligned to the chip's left edge, auto-clamped to the viewport and auto-dismissed on scroll, keydown, or leave.
- **Click to fill & switch smoothly**: Clicking any chip fills the Antigravity Lexical composer cleanly; clicking another chip swaps the prompt cleanly.
- **Deduplicates against Powertools `[Tab]` predictions**: Read-only DOM check avoids repeating any currently visible Powertools inline prediction.
- **Configurable trigger modes**:
  - `on-reply-complete` (default): Generates automatically when a turn finishes + manual `↻` refresh (zero unsolicited API calls when browsing history).
  - `on-visit` (opt-in): Also auto-generates after a 350 ms dwell when opening an uncached conversation.
- **Built-in Sidecar Settings UI**:
  - Powertools-style 3-column picker (provider rail / searchable scrollable model list / thinking level) with automatic `/models` fetching and protocol detection across OpenAI Chat Completions, OpenAI Responses, Anthropic, and Gemini APIs, including per-model native endpoints and reasoning levels.
  - One-click batch latency test in the picker toolbar (bounded concurrency, inline queued / testing / color-coded latency / timeout / error badges, and cancel support).
  - Configurable request timeout (15s–120s, default 45s). Optionally prefills non-secret endpoint metadata from Powertools `ai-providers.json` (read-only) while keeping your API key isolated in this plugin's own `0600` config or an environment variable.

## Installation

Requires Node.js 22.13+ (or Antigravity's bundled runtime) and Antigravity's local debug port (automatically enabled when using Agy Powertools).

macOS / Linux:

```bash
git clone https://github.com/huron09280/agy-powertools-mods-followup-cards.git
cd agy-powertools-mods-followup-cards
sh install.sh
```

Windows PowerShell:

```powershell
git clone https://github.com/huron09280/agy-powertools-mods-followup-cards.git
cd agy-powertools-mods-followup-cards
.\install.ps1
```

Fully quit and reopen Antigravity, then open the **Follow-up Cards** sidecar panel to configure your model and API key (or env var such as `OPENAI_API_KEY`) and click **Save Settings**.

## Runtime Scope & Security Disclosure

Designed strictly according to the [Agy Powertools Companion Plugin Guide](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md):

- **Side-by-side coexistence**: Installed into `~/.gemini/config/plugins/agy-powertools-mods-followup-cards/`. Never modifies `agy-powertools/`, `app.asar`, or Antigravity binaries.
- **Local filesystem access**:
  - Writes only its own plugin directory, its own `plugins["agy-powertools-mods-followup-cards"]` entry in `~/.gemini/config/config.json`, and its private config at `~/.gemini/antigravity/plugin_data/agy-powertools-mods-followup-cards/config.json` (file mode `0600`).
  - Optionally reads non-secret provider metadata (`name`, `protocol`, `baseUrl`, `models`) read-only from `~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json`, and when "Follow Powertools intent prediction model" is enabled, reads only the non-secret model selection fields (`betaAiPredictModel`, `betaAiModel`, `betaAiPredictEffort`) from `agy-powertools/settings.json` read-only. **Never accesses OS keyrings, Powertools credentials, or OAuth refresh tokens.**
  - Reads Antigravity's `DevToolsActivePort` read-only to attach over loopback CDP.
- **Registered components**: Registers 1 Sidecar (`sidecars/followup-cards`) with an auxiliary settings web UI. Registers no MCP server and no hooks.
- **Network requests**: Sends outbound requests only to the user-configured LLM API endpoint for follow-up generation, model listing (`/models`), or connection/latency tests. Zero telemetry and zero remote code downloads.
- **Safe DOM rendering**: Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `eval`. All CSS/DOM/global identifiers are namespaced with `.ptmod-followup-*` / `__ptmodFollowup*`.

## Uninstall

macOS / Linux:

```bash
sh uninstall.sh
# Also remove private plugin config:
sh uninstall.sh --purge-data
```

Windows PowerShell:

```powershell
.\uninstall.ps1
# Also remove private plugin config:
.\uninstall.ps1 -PurgeData
```

## Tests

```bash
npm test
```

## License

[MIT](LICENSE)
