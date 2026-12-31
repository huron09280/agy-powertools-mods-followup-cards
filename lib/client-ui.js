(() => {
  'use strict';

  const CLIENT_VERSION = '1.0.10';
  const STYLE_ID = 'ptmod-followup-style';
  const ROW_ATTR = 'data-ptmod-followup-row';
  const POP_ID = 'ptmod-followup-tip-pop';

  const STYLES = `
.${ROW_ATTR}, [data-testid="ptmod-followup-row"] {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  width: 100%;
  flex: 1 0 100%;
  align-self: stretch;
  box-sizing: border-box;
  margin-top: 8px;
  margin-bottom: 4px;
  max-width: 100%;
  font-family: inherit;
}
.ptmod-followup-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 240px;
  padding: 4px 10px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--secondary, rgba(127, 127, 127, 0.12)) 78%, transparent);
  color: color-mix(in srgb, var(--muted-foreground, #71717a) 88%, transparent);
  font-family: inherit;
  font-size: 12px;
  font-weight: var(--agy-fw-normal, 400);
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
  transition: background-color 140ms ease, color 140ms ease;
}
.ptmod-followup-chip:hover,
.ptmod-followup-chip:focus-visible {
  background: color-mix(in srgb, var(--secondary, rgba(127, 127, 127, 0.18)) 100%, transparent);
  color: var(--foreground, #18181b);
  outline: none;
}
.ptmod-followup-chip[data-active="true"] {
  background: color-mix(in srgb, var(--secondary, rgba(127, 127, 127, 0.22)) 100%, transparent);
  color: var(--foreground, #18181b);
}
.ptmod-followup-chip-icon {
  flex: 0 0 auto;
  opacity: 0.72;
  font-size: 11px;
  line-height: 1;
}
.ptmod-followup-chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ptmod-followup-refresh {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: color-mix(in srgb, var(--muted-foreground, #71717a) 78%, transparent);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform 200ms ease;
}
.ptmod-followup-refresh:hover,
.ptmod-followup-refresh:focus-visible {
  background: color-mix(in srgb, var(--secondary, rgba(127, 127, 127, 0.14)) 100%, transparent);
  color: var(--foreground, #18181b);
  outline: none;
}
.ptmod-followup-refresh[data-loading="true"] {
  animation: ptmod-followup-spin 0.9s linear infinite;
  pointer-events: none;
}
@keyframes ptmod-followup-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
#${POP_ID} {
  position: fixed;
  z-index: 2147483600;
  max-width: min(380px, calc(100vw - 24px));
  padding: 9px 12px;
  border: none;
  border-radius: 10px;
  background: var(--card, #ffffff);
  color: var(--foreground, #18181b);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.08);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: var(--agy-fw-normal, 400);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  pointer-events: none;
  opacity: 0;
  transform: translateY(3px);
  transition: opacity 110ms ease, transform 110ms ease;
}
#${POP_ID}[data-visible="true"] {
  opacity: 1;
  transform: translateY(0);
}
:root.dark #${POP_ID},
body[data-agy-theme="dark"] #${POP_ID} {
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45), 0 2px 10px rgba(0, 0, 0, 0.3);
}
`;

  function hashText(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function createFollowupCardsController(env = {}) {
    const doc = env.document || (typeof document !== 'undefined' ? document : null);
    const win = env.window || (typeof window !== 'undefined' ? window : null);
    const request = typeof env.request === 'function' ? env.request : async () => ({ ok: false });
    const getPathname = typeof env.getPathname === 'function'
      ? env.getPathname
      : () => (win?.location?.pathname || (typeof location !== 'undefined' ? location.pathname : ''));
    const getSearch = typeof env.getSearch === 'function'
      ? env.getSearch
      : () => (win?.location?.search || (typeof location !== 'undefined' ? location.search : ''));

    if (!doc) return { version: CLIENT_VERSION, isHealthy: () => false, dispose() {} };

    let disposed = false;
    let config = {
      enabled: true,
      hasApiKey: false,
      model: '',
      triggerMode: 'on-reply-complete',
      language: 'auto',
      maxCards: 3,
      ...(env.initialConfig || {})
    };

    const MAX_CACHE_ENTRIES = 64;
    const COMPLETION_GRACE_MS = 12000;
    const BUSY_POLL_MS = 1000;
    const TERMINAL_REASONS = new Set([1, 2, 3, 6, 11]);
    const RUNNING_TASK_TEXT_RE = /(?:\b[1-9]\d*\s+(?:tasks?|subagents?|background\s+tasks?)\s+running\b|[1-9]\d*\s*个(?:任务|子任务|子智能体|后台任务)运行中)/i;
    const DOM_STATUS_EXCLUDED_SELECTOR = [
      `[${ROW_ATTR}]`,
      '[data-testid="ptmod-followup-popover"]',
      '[data-markdown-root]',
      '[data-testid="user-message-bubble"]',
      '[data-testid="user-input-step"]',
      '[data-testid="agent-response"]',
      '[data-testid="tool-group-collapsible"]',
      '[data-testid="worked-for-collapsible"]',
      '[data-testid="subagent-group-collapsible"]',
      '[data-testid="mcp-tool-step"]',
      '[data-testid="step-plan"]',
      '[data-testid="side-question-tab-conversation"]',
      '[data-testid="side-question-drawer"]',
      '[data-agy-powertools-root]',
      '[contenteditable="true"]',
      '[data-lexical-editor="true"]'
    ].join(', ');
    const cacheByConvTurn = new Map(); // `${convId}::${turnId}` -> suggestions[]
    let currentConvId = '';
    let lastTurnId = '';
    let seenTurnId = '';
    let lastErrorMsg = '';
    let prevRunning = false;
    let pendingCompletionConvId = '';
    let pendingCompletionAt = 0;
    let activeAppliedPrompt = '';
    let activeAppliedConvId = '';
    let activeReqSeq = 0;
    let isLoading = false;
    let syncTimer = null;
    let dwellTimer = null;
    let busyPollTimer = null;
    let configPollTimer = null;
    let popoverEl = null;
    let popoverOwner = null;
    let observer = null;
    let observedBody = null;

    function isConfigReady() {
      if (!config.enabled || !config.model) return false;
      if (typeof config.ready === 'boolean') return config.ready;
      return Boolean(config.hasApiKey || config.isLoopback);
    }

    function getCachedSuggestions(key) {
      if (!cacheByConvTurn.has(key)) return [];
      const value = cacheByConvTurn.get(key);
      cacheByConvTurn.delete(key);
      cacheByConvTurn.set(key, value);
      return value;
    }

    function setCachedSuggestions(key, suggestions) {
      cacheByConvTurn.delete(key);
      cacheByConvTurn.set(key, suggestions);
      while (cacheByConvTurn.size > MAX_CACHE_ENTRIES) {
        const oldest = cacheByConvTurn.keys().next().value;
        cacheByConvTurn.delete(oldest);
      }
    }

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;

    function ensureStyles() {
      const existing = doc.getElementById?.(STYLE_ID);
      if (existing && existing.isConnected !== false) return true;
      const head = doc.head || doc.body || doc.documentElement;
      if (!head) return false;
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLES;
      head.appendChild(style);
      return true;
    }

    function ensureObserver() {
      if (typeof MutationObserver === 'undefined') return true;
      const body = doc.body;
      if (!body || body.isConnected === false) return false;
      if (observer && observedBody === body) return true;
      if (observer) {
        try { observer.disconnect(); } catch {}
        observer = null;
        observedBody = null;
      }
      observer = new MutationObserver(mutations => {
        for (const m of mutations) {
          if (m.target?.closest?.(`[${ROW_ATTR}]`) || m.target?.id === POP_ID) continue;
          scheduleSync();
          return;
        }
      });
      observer.observe(body, { childList: true, subtree: true });
      observedBody = body;
      return true;
    }

    function isHealthy() {
      if (disposed) return false;
      if (!doc.body || doc.body.isConnected === false) return false;
      const styleEl = doc.getElementById?.(STYLE_ID);
      if (!styleEl || styleEl.isConnected === false) return false;
      if (typeof MutationObserver !== 'undefined' && (!observer || observedBody !== doc.body)) return false;
      return true;
    }

    function readConversationIdFromFiber(el) {
      if (!el || typeof el !== 'object') return '';
      try {
        const key = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (!key) return '';
        for (let n = el[key], depth = 0; n && depth < 80; n = n.return, depth++) {
          const p = n.memoizedProps;
          const id =
            p?.conversationId ||
            p?.effectiveCascadeId ||
            p?.cascadeId ||
            p?.value?.cascadeId ||
            p?.value?.cascadeContext?.cascadeId ||
            p?.value?.cascadeContext?.state?.conversationId;
          if (typeof id === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(id)) return id;
        }
      } catch {}
      return '';
    }

    function currentConversationId() {
      const path = String(getPathname() || '');
      const m = path.match(/^\/c\/([a-zA-Z0-9_-]{4,128})(?:\/|$)/);
      if (m) return m[1];

      // Antigravity 2.40+ may render a live conversation view while location.pathname stays
      // on /onboarding?login=true&redirect=%2Fc%2F... or another shell route.
      const activeView = findActiveConversationView();
      if (!activeView) return '';

      const composer = findMainComposer();
      const fromFiber =
        readConversationIdFromFiber(composer?.closest?.('[data-testid="agent-input-box"]') || composer) ||
        readConversationIdFromFiber(activeView);
      if (fromFiber) return fromFiber;

      const search = String(getSearch() || '');
      if (search) {
        try {
          let redirect = '';
          if (typeof URLSearchParams === 'function') {
            redirect = String(new URLSearchParams(search).get('redirect') || '');
          } else {
            const rawMatch = search.match(/(?:^|[?&])redirect=([^&]+)/);
            if (rawMatch) redirect = decodeURIComponent(rawMatch[1].replace(/\+/g, ' '));
          }
          const rm = redirect.match(/^\/c\/([a-zA-Z0-9_-]{4,128})(?:\/|\?|$)/);
          if (rm) return rm[1];
        } catch {}
      }
      return '';
    }

    function isElementVisible(el) {
      if (!el || el.isConnected === false) return false;
      try {
        if (el.closest?.('[hidden],[aria-hidden="true"],[inert],[data-state="closed"]')) return false;
        if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
          return false;
        }
        let cur = el;
        while (cur && cur.nodeType !== 9) {
          const style = win?.getComputedStyle?.(cur);
          if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
          cur = cur.parentElement;
        }
        if (typeof el.getBoundingClientRect === 'function') {
          const rect = el.getBoundingClientRect();
          if (rect && (rect.width === 0 || rect.height === 0)) return false;
          const vw = Number(win?.innerWidth) || 0;
          const vh = Number(win?.innerHeight) || 0;
          if (vw > 0 && vh > 0 && rect && (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh)) {
            return false;
          }
        }
      } catch {}
      return true;
    }

    function isSideQuestionNode(node) {
      try {
        return Boolean(node?.closest?.('[data-testid="side-question-tab-conversation"],[data-testid="side-question-drawer"]'));
      } catch {
        return false;
      }
    }

    function findActiveConversationView() {
      try {
        const views = [...doc.querySelectorAll('[data-testid="conversation-view"]')]
          .filter(v => !isSideQuestionNode(v));
        if (!views.length) return null;
        if (views.length === 1) return views[0];
        const visible = views.filter(isElementVisible);
        return visible[visible.length - 1] || views[views.length - 1];
      } catch {
        return null;
      }
    }

    function findMainComposer() {
      const activeView = findActiveConversationView();
      const scopes = activeView ? [activeView, doc] : [doc];
      const selector = '[data-testid="agent-input-box"] [data-lexical-editor="true"], [data-testid="agent-input-box"] [contenteditable="true"], .surface-composer-card [data-lexical-editor="true"], .surface-composer-card [contenteditable="true"]';
      for (const scope of scopes) {
        try {
          const editors = [...scope.querySelectorAll(selector)].filter(el => !isSideQuestionNode(el));
          const visible = editors.filter(isElementVisible);
          if (visible.length) return visible[visible.length - 1];
          if (editors.length && scope === activeView) return editors[editors.length - 1];
        } catch {}
      }
      return null;
    }

    function readComposerText(editor) {
      if (!editor) return '';
      try {
        const raw = typeof editor.innerText === 'string' ? editor.innerText : String(editor.textContent || '');
        return raw.replace(/\u200b/g, '').replace(/\r\n?/g, '\n').trim();
      } catch {
        return '';
      }
    }

    function fillComposerText(text) {
      const editor = findMainComposer();
      if (!editor || !text) return false;

      // 1. Direct Lexical editor API (cleanest for Antigravity 2.39)
      try {
        const lex = editor.__lexicalEditor;
        if (lex && typeof lex.update === 'function') {
          let wrote = false;
          lex.update(() => {
            const root = lex.getEditorState?.()?._nodeMap?.get?.('root');
            if (!root) return;
            if (typeof root.clear === 'function') {
              try { root.clear(); } catch {}
            }
            const sel = typeof root.selectEnd === 'function' ? root.selectEnd() : null;
            if (!sel) return;
            const lines = String(text).split('\n');
            if (lines.length > 1 && typeof sel.insertParagraph === 'function') {
              for (let i = 0; i < lines.length; i++) {
                if (lines[i]) sel.insertText?.(lines[i]);
                if (i < lines.length - 1) sel.insertParagraph();
              }
            } else {
              sel.insertText?.(text);
            }
            wrote = true;
          }, { discrete: true });
          if (wrote && readComposerText(editor)) {
            try { editor.focus?.(); } catch {}
            return true;
          }
        }
      } catch {}

      // 2. Native DOM Selection + execCommand fallback (Lexical listens to beforeinput/input)
      try {
        editor.focus?.();
        const selection = win?.getSelection?.();
        if (selection && typeof doc.createRange === 'function') {
          const range = doc.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        if (typeof doc.execCommand === 'function') {
          const ok = doc.execCommand('insertText', false, text);
          if (ok && readComposerText(editor)) return true;
        }
      } catch {}

      // 3. Last-resort direct text assignment + input event (works in headless tests)
      try {
        editor.textContent = text;
        if (typeof win?.Event === 'function') {
          editor.dispatchEvent(new win.Event('input', { bubbles: true }));
        }
        return readComposerText(editor) === String(text).trim();
      } catch {
        return false;
      }
    }

    function readPowertoolsInlineGhost() {
      try {
        const ghost = doc.querySelector('[data-testid="agy-composer-ghost-text"] .agy-beta-ghost-label, .agy-composer-predict-ghost, [data-testid="agy-composer-predict-ghost"]');
        if (!ghost || !isElementVisible(ghost)) return '';
        const host = ghost.closest?.('[data-agy-ghost-phase]');
        if (host && host.getAttribute('data-agy-ghost-phase') === 'loading') return '';
        const text = String(ghost.textContent || '').replace(/\s*Tab\s*$/i, '').trim();
        return text.length >= 3 ? text : '';
      } catch {
        return '';
      }
    }

    function isTerminalReason(reason) {
      return TERMINAL_REASONS.has(reason);
    }

    function hasVisibleStopButton(view) {
      if (!view) return false;
      try {
        const stopBtn = view.querySelector('[data-testid="input-cancel-button"], [data-testid="stop-button"], [data-testid="cancel-button"], button[aria-label*="Stop"], button[aria-label*="停止"], button[aria-label*="Cancel generation"], button[aria-label*="取消生成"]');
        if (stopBtn && isElementVisible(stopBtn) && !stopBtn.disabled) return true;
        const composerCancel = view.querySelector('[data-testid="agent-input-box"] button[aria-label^="Cancel"], [data-testid="agent-input-box"] button[aria-label*="取消"], .surface-composer-card button[aria-label^="Cancel"], .surface-composer-card button[aria-label*="取消"]');
        if (composerCancel && isElementVisible(composerCancel) && !composerCancel.disabled) return true;
      } catch {}
      return false;
    }

    function checkNativeAdapterBusy(convId) {
      if (!convId) return null;
      try {
        const adapter = globalThis.__agyNativeAdapter || win?.__agyNativeAdapter;
        if (!adapter || typeof adapter.executionState !== 'function') return null;
        const exec = adapter.executionState(convId);
        if (!exec || typeof exec !== 'object') return null;
        const st = Number(exec.status || 0);
        if (st === 2 || st === 3 || st === 4) return true;
        if (exec.live?.waiting || (Array.isArray(exec.waitingSteps) && exec.waitingSteps.length > 0)) return true;
        const activeSubs = Array.isArray(exec.activeSubagents) ? exec.activeSubagents : [];
        if (activeSubs.some(s => s && !s.isSideQuestion)) {
          return true;
        }
        const hasOnlySideQuestions = Boolean(
          exec.hasOnlySideQuestions ||
          (activeSubs.length > 0 && activeSubs.every(s => Boolean(s?.isSideQuestion)))
        );
        if (!hasOnlySideQuestions) {
          if (exec.hasRunningSubagents || exec.hasActiveChildren) return true;
          if (st === 1 && !isTerminalReason(exec.terminationReason) && Boolean(exec.notFullyIdle)) return true;
        }
        return false;
      } catch {
        return null;
      }
    }

    function isSideQuestionSummary(entry) {
      if (!entry || typeof entry !== 'object') return false;
      const meta = entry.trajectoryMetadata || {};
      return entry.trajectoryType === 22 || meta.trajectoryType === 22
        || Boolean(entry.isSideQuestion || meta.isSideQuestion)
        || Boolean(
          entry.baseTrajectoryIdentifier?.identifier?.value
          || meta.baseTrajectoryIdentifier?.identifier?.value
          || entry.parentCascadeId
          || meta.parentCascadeId
        );
    }

    function parentIdOfSummary(entry) {
      if (!entry || typeof entry !== 'object') return '';
      const meta = entry.trajectoryMetadata || {};
      return String(
        meta.parentConversationId
        || entry.parentConversationId
        || meta.parentCascadeId
        || entry.parentCascadeId
        || entry.baseTrajectoryIdentifier?.identifier?.value
        || meta.baseTrajectoryIdentifier?.identifier?.value
        || ''
      ).trim();
    }

    function rootOfSummary(summaries, id) {
      let cur = id;
      for (let depth = 0; depth < 8 && cur; depth++) {
        const item = summaries[cur];
        const root = item?.trajectoryMetadata?.rootConversationId || item?.rootConversationId;
        if (root && root !== cur) return String(root).trim();
        const parent = parentIdOfSummary(item);
        if (!parent || parent === cur) return cur;
        cur = parent;
      }
      return cur;
    }

    function isSummaryDirectlyActive(entry) {
      if (!entry || typeof entry !== 'object' || entry.killed) return false;
      const st = Number(entry.status || 0);
      if (st === 2 || st === 3 || st === 4) return true;
      if (Array.isArray(entry.waitingSteps) && entry.waitingSteps.length > 0) return true;
      return false;
    }

    function isSummaryActive(entry, { allowNotFullyIdle = true } = {}) {
      if (!entry || typeof entry !== 'object' || entry.killed) return false;
      if (isSummaryDirectlyActive(entry)) return true;
      const st = Number(entry.status || 0);
      const reason = entry.executorMetadata?.terminationReason ?? entry.latestExecutorTerminationReason ?? entry.terminationReason;
      if (allowNotFullyIdle) {
        if (entry.hasRunningSubagents || entry.hasActiveChildren) return true;
        if (st === 1 && !isTerminalReason(reason) && Boolean(entry.notFullyIdle)) return true;
      }
      return false;
    }

    function checkFiberReduxBusy(convId, view) {
      if (!convId) return null;
      try {
        const composer = findMainComposer();
        const candidates = [
          composer,
          composer?.closest?.('[data-testid="agent-input-box"]'),
          view,
          doc.querySelector?.('[aria-label="Message input"], [data-agy-original-aria-label="Message input"]'),
          doc.querySelector?.('#root')?.firstElementChild,
          doc.body?.firstElementChild
        ];
        const seenEls = new Set();
        let reduxStore = null;
        let agentState = null;

        for (const el of candidates) {
          if (!el || typeof el !== 'object' || seenEls.has(el)) continue;
          seenEls.add(el);
          let key = '';
          try {
            key = Object.keys(el).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) || '';
          } catch {}
          if (!key) continue;
          for (let n = el[key], depth = 0; n && depth < 120; n = n.return, depth++) {
            const val = n.memoizedProps?.value;
            if (!val || typeof val !== 'object') continue;
            if (!reduxStore && typeof val.store?.getState === 'function') {
              reduxStore = val.store;
            }
            if (!agentState) {
              const provider = val.cascadeContext?.state?.agentStateProvider || val.agentStateProvider;
              if (provider && typeof provider.getState === 'function') {
                let candidate = null;
                try { candidate = provider.getState(); } catch {}
                if (candidate && (!candidate.conversationId || candidate.conversationId === convId)) {
                  agentState = candidate;
                }
              }
            }
            if (reduxStore && agentState) break;
          }
          if (reduxStore && agentState) break;
        }

        if (agentState && !agentState.killed) {
          if (isSummaryDirectlyActive(agentState)) return true;
          const slice = agentState.trajectorySlice;
          const steps = Array.isArray(slice?.stepsInSlice) ? slice.stepsInSlice : null;
          const turnStart = Array.isArray(agentState.turns) ? agentState.turns[agentState.turns.length - 1]?.startStepIndex : null;
          if (steps && Number.isInteger(turnStart)) {
            const baseIdx = Number(slice?.stepsSlice?.startIndex || 0);
            if (steps.some((step, idx) => baseIdx + idx >= turnStart && step?.status === 9)) return true;
          }
        }

        const summaries = reduxStore?.getState?.()?.trajectorySummaries?.summaries;
        const own = summaries && typeof summaries === 'object' ? summaries[convId] : null;
        if (own && isSummaryDirectlyActive(own)) return true;

        let hasActiveSideQuestion = false;
        if (summaries && typeof summaries === 'object') {
          for (const [id, entry] of Object.entries(summaries)) {
            if (!entry || id === convId) continue;
            const parentId = parentIdOfSummary(entry);
            const rootId = rootOfSummary(summaries, id);
            if (parentId !== convId && rootId !== convId) continue;
            if (!isSummaryActive(entry)) continue;
            if (isSideQuestionSummary(entry)) {
              hasActiveSideQuestion = true;
            } else {
              return true;
            }
          }
        }

        if (!hasActiveSideQuestion) {
          if (own && isSummaryActive(own)) return true;
          if (agentState && !agentState.killed && isSummaryActive(agentState)) return true;
        }

        if (own || agentState) return false;
        return null;
      } catch {
        return null;
      }
    }

    function isNodeStaticallyHidden(node) {
      try {
        if (node.getAttribute?.('hidden') !== null) return true;
        if (node.getAttribute?.('aria-hidden') === 'true') return true;
        if (node.getAttribute?.('inert') !== null) return true;
        if (node.getAttribute?.('data-state') === 'closed') return true;
      } catch {}
      return false;
    }

    function hasVisibleRunningTaskStatus(view) {
      if (!view) return false;
      const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'CANVAS', 'TEXTAREA', 'INPUT']);
      const visit = (node, depth) => {
        if (!node || depth > 24) return { busy: false, text: '' };
        const tag = String(node.tagName || '').toUpperCase();
        if (tag && skipTags.has(tag)) return { busy: false, text: '' };
        if (node.id === POP_ID || node.matches?.(DOM_STATUS_EXCLUDED_SELECTOR)) {
          return { busy: false, text: '' };
        }
        if (node !== view && isNodeStaticallyHidden(node)) {
          return { busy: false, text: '' };
        }
        const kids = node.children || [];
        if (!kids.length) {
          const text = String(node.textContent || '').trim();
          if (text && text.length <= 160 && RUNNING_TASK_TEXT_RE.test(text) && isElementVisible(node)) {
            return { busy: true, text: '' };
          }
          return { busy: false, text: text.length <= 80 ? text : '' };
        }
        let directText = '';
        if (node.childNodes && node.childNodes.length > kids.length) {
          for (const cn of node.childNodes) {
            if (cn && cn.nodeType === 3) directText += String(cn.nodeValue || '');
          }
          directText = directText.trim();
          if (directText && directText.length <= 160 && RUNNING_TASK_TEXT_RE.test(directText) && isElementVisible(node)) {
            return { busy: true, text: '' };
          }
        }
        const parts = directText ? [directText] : [];
        let totalLen = directText.length;
        for (const child of kids) {
          const res = visit(child, depth + 1);
          if (res.busy) return { busy: true, text: '' };
          if (res.text && totalLen <= 120) {
            parts.push(res.text);
            totalLen += res.text.length + 1;
          }
        }
        if (node !== view && parts.length > 1 && totalLen <= 120) {
          const joined = parts.join(' ').trim();
          if (RUNNING_TASK_TEXT_RE.test(joined) && isElementVisible(node)) {
            return { busy: true, text: '' };
          }
          return { busy: false, text: joined };
        }
        return { busy: false, text: parts.length === 1 && totalLen <= 80 ? parts[0] : '' };
      };
      try {
        return visit(view, 0).busy;
      } catch {
        return false;
      }
    }

    function isConversationBusy(convId = currentConversationId()) {
      const view = findActiveConversationView();
      // Layer 1: Visible & enabled Stop/Cancel button
      if (hasVisibleStopButton(view)) return true;
      // Layer 2: Powertools native adapter executionState (definitive when available)
      const adapterBusy = checkNativeAdapterBusy(convId);
      if (adapterBusy !== null) return adapterBusy;
      // Layer 3: React Fiber -> Redux trajectorySummaries & agentStateProvider (definitive when available)
      const fiberBusy = checkFiberReduxBusy(convId, view);
      if (fiberBusy !== null) return fiberBusy;
      // Layer 4: Scoped DOM fallback only when neither adapter nor Fiber/Redux state is reachable
      return hasVisibleRunningTaskStatus(view);
    }

    function startBusyPoll() {
      if (disposed || busyPollTimer !== null) return;
      busyPollTimer = setInterval(() => {
        if (disposed || doc.hidden) return;
        sync();
      }, BUSY_POLL_MS);
    }

    function stopBusyPoll() {
      if (busyPollTimer === null) return;
      clearInterval(busyPollTimer);
      busyPollTimer = null;
    }

    function isExcludedMessageAncestor(el) {
      try {
        return Boolean(el?.closest?.(`[${ROW_ATTR}], [data-agy-powertools-root], [data-testid="subagent-tab-conversation"], [data-testid="side-question-tab-conversation"], [data-testid="side-question-drawer"]`));
      } catch {
        return false;
      }
    }

    const ASSISTANT_NOISE_SELECTOR = [
      `[${ROW_ATTR}]`,
      '[data-agy-powertools-root]',
      '[data-agy-translate-root]',
      '[data-testid="tool-group-collapsible"]',
      '[data-testid="worked-for-collapsible"]',
      '[data-testid="subagent-group-collapsible"]',
      '[data-testid="mcp-tool-step"]',
      '[data-testid="step-plan"]',
      '[data-testid="cascade-system-message-toolbar"]',
      '[data-testid="response-footer"]',
      '[data-testid="message-actions"]',
      '[data-testid="assistant-actions"]',
      '[data-testid*="thought"]',
      '[data-testid*="thinking"]',
      '[aria-hidden="true"]'
    ].join(', ');

    function preserveHeadAndTail(text, maxLen = 1800) {
      const s = String(text || '').replace(/\n{3,}/g, '\n\n').trim();
      if (!s || s.length <= maxLen) return s;
      const sep = '\n...\n';
      const available = Math.max(0, maxLen - sep.length);
      const headBudget = Math.min(420, Math.floor(available * 0.28));
      const tailBudget = Math.max(0, available - headBudget);
      return `${s.slice(0, headBudget).trimEnd()}${sep}${s.slice(-tailBudget).trimStart()}`;
    }

    function extractUserElementText(root) {
      if (!root) return '';
      try {
        const bubble = root.querySelector?.('[data-testid="user-message-bubble"]') || root;
        const raw = typeof bubble.innerText === 'string' ? bubble.innerText : String(bubble.textContent || '');
        return preserveHeadAndTail(raw, 900);
      } catch {
        return '';
      }
    }

    function extractAssistantElementText(root) {
      if (!root) return '';
      try {
        // Collect ALL non-noise markdown/response segments so intermediate progress lines
        // never eclipse the actual final answer and closing questions at the end.
        const blocks = [...(root.querySelectorAll?.('[data-markdown-root], [data-testid="planner-response-text"]') || [])]
          .filter(el => !el.closest?.(ASSISTANT_NOISE_SELECTOR));
        if (blocks.length) {
          const leafBlocks = blocks.filter(el => !blocks.some(other => other !== el && el.contains?.(other)));
          const parts = leafBlocks
            .map(el => (typeof el.innerText === 'string' ? el.innerText : String(el.textContent || '')).trim())
            .filter(Boolean);
          if (parts.length) {
            return preserveHeadAndTail(parts.join('\n\n'), 1800);
          }
        }
        // Fallback tree walk skipping buttons, scripts, styles, and noise collapsibles
        const skipTags = new Set(['BUTTON', 'STYLE', 'SCRIPT', 'NOSCRIPT', 'SVG', 'CANVAS']);
        const walk = node => {
          if (!node) return '';
          if (node.nodeType === 3) return String(node.nodeValue || '');
          const tag = String(node.tagName || '').toUpperCase();
          if (tag && skipTags.has(tag)) return '';
          if (node !== root && node.matches?.(ASSISTANT_NOISE_SELECTOR)) return '';
          const kids = node.childNodes || node.children;
          if (!kids || !kids.length) return String(node.textContent || '');
          const out = [];
          for (const k of kids) {
            const chunk = walk(k);
            if (chunk) out.push(chunk);
          }
          return out.join(tag === 'P' || tag === 'DIV' || tag === 'LI' ? '\n' : '');
        };
        const walked = walk(root);
        return preserveHeadAndTail(walked || String(root.innerText || root.textContent || ''), 1800);
      } catch {
        return '';
      }
    }

    function isHorizontalFlexRow(el) {
      if (!el) return false;
      try {
        const cs = win?.getComputedStyle?.(el);
        if (!cs) return false;
        const disp = String(cs.display || '');
        const dir = String(cs.flexDirection || 'row');
        return disp.includes('flex') && !dir.startsWith('column');
      } catch {
        return false;
      }
    }

    function extractVisibleTurns() {
      const view = findActiveConversationView();
      if (!view) return { turns: [], turnId: '', anchor: null };

      // 1. Primary: Antigravity 2.39 real DOM step elements
      const agySteps = [...view.querySelectorAll('[data-testid="user-input-step"], [data-testid="agent-response"]')]
        .filter(el => !isExcludedMessageAncestor(el));

      const turns = [];
      let firstUserGoal = '';
      let totalTurns = 0;
      if (agySteps.length) {
        let current = null;
        for (const step of agySteps) {
          const tid = step.getAttribute?.('data-testid');
          if (tid === 'user-input-step') {
            if (current && (current.user || current.assistant)) turns.push(current);
            const uText = extractUserElementText(step);
            if (!firstUserGoal && uText) firstUserGoal = preserveHeadAndTail(uText, 360);
            current = { user: uText, assistant: '' };
          } else if (tid === 'agent-response') {
            const text = extractAssistantElementText(step);
            if (!text) continue;
            if (!current) current = { user: '', assistant: text };
            else if (!current.assistant) current.assistant = text;
            else current.assistant = preserveHeadAndTail(`${current.assistant}\n\n${text}`, 2000);
          }
        }
        if (current && (current.user || current.assistant)) turns.push(current);
        totalTurns = turns.length;
      } else {
        // 2. Fallback: generic message testids / roles
        const userEls = [...view.querySelectorAll('[data-testid="user-message"], [data-message-author="user"], .user-message')]
          .filter(el => !isExcludedMessageAncestor(el) && isElementVisible(el));
        const assistantEls = [...view.querySelectorAll('[data-testid="assistant-message"], [data-testid="model-response"], [data-message-author="assistant"], .assistant-message')]
          .filter(el => !isExcludedMessageAncestor(el) && isElementVisible(el));
        const maxLen = Math.max(userEls.length, assistantEls.length);
        totalTurns = maxLen;
        if (userEls.length) {
          firstUserGoal = preserveHeadAndTail(String(userEls[0].innerText || userEls[0].textContent || ''), 360);
        }
        for (let i = Math.max(0, maxLen - 3); i < maxLen; i++) {
          const u = userEls[i] ? preserveHeadAndTail(String(userEls[i].innerText || userEls[i].textContent || ''), 900) : '';
          const a = assistantEls[i] ? preserveHeadAndTail(String(assistantEls[i].innerText || assistantEls[i].textContent || ''), 1800) : '';
          if (u || a) turns.push({ user: u, assistant: a });
        }
      }

      const recentTurns = turns.slice(-3);
      const anchor = findLatestReplyFooterAnchor(view, agySteps);
      const latest = recentTurns[recentTurns.length - 1];
      const turnId = latest && (latest.assistant || latest.user)
        ? `t-${hashText(`${latest.user}\0${latest.assistant}`)}`
        : '';

      return { turns: recentTurns, firstUserGoal, totalTurns, turnId, anchor };
    }

    function findLatestReplyFooterAnchor(view, agyStepsArg = null) {
      if (!view) return null;
      const agySteps = Array.isArray(agyStepsArg)
        ? agyStepsArg
        : [...view.querySelectorAll('[data-testid="user-input-step"], [data-testid="agent-response"]')].filter(el => !isExcludedMessageAncestor(el));

      // 1. Primary: Antigravity 2.39 real DOM structure (agent-response + action/meta footer row)
      if (agySteps.length) {
        const lastStep = agySteps[agySteps.length - 1];
        if (lastStep.getAttribute?.('data-testid') !== 'agent-response') return null;

        const boxes = [lastStep];
        for (let cur = lastStep.parentElement, depth = 0; cur && depth < 6; cur = cur.parentElement, depth++) {
          if (cur === doc.body || cur === doc.documentElement || cur === view) break;
          if (cur.matches?.('[data-testid="conversation-view"], .surface-composer-card')) break;
          if (cur.querySelector?.('[data-testid="agent-input-box"], .surface-composer-card, [data-testid="model-selector-trigger"]')) break;
          if (cur.querySelectorAll?.('[data-testid="agent-response"]').length !== 1) break;
          boxes.push(cur);
        }
        const outerBox = boxes[boxes.length - 1];
        const footerExcluded = `[data-markdown-root], [data-testid="user-input-step"], [${ROW_ATTR}], .surface-composer-card`;
        const isValidFooterHit = el => Boolean(el && !el.closest?.(footerExcluded));

        let anchorEl = null;
        const footerSelectors = [
          '[data-agy-powertools-root="turn-meta"]',
          '[data-testid="agy-turn-meta"]',
          '[data-agy-powertools-root="response-actions"]',
          'button[aria-label="Bad response"]',
          'button[aria-label="Good response"]',
          'button[aria-label="Fork Conversation"]',
          'button[aria-label="无帮助"]',
          'button[aria-label="有帮助"]',
          'button[aria-label="Copy"]',
          'button[aria-label="复制"]',
          '[data-testid="response-footer"]'
        ];
        for (const sel of footerSelectors) {
          const hits = [...outerBox.querySelectorAll(sel)].filter(isValidFooterHit);
          if (hits.length) {
            anchorEl = hits[hits.length - 1];
            break;
          }
        }

        if (anchorEl) {
          let footerRow = anchorEl;
          while (footerRow.parentElement) {
            const parent = footerRow.parentElement;
            if (parent === doc.body || parent === doc.documentElement || parent === view) break;
            if (parent.matches?.('[data-testid="conversation-view"], .surface-composer-card')) break;
            if (parent.querySelector?.('[data-testid="agent-input-box"], .surface-composer-card, [data-testid="model-selector-trigger"]')) break;
            if (isHorizontalFlexRow(parent)) {
              footerRow = parent;
              continue;
            }
            if (footerRow === outerBox) break;
            const parentHasContent = Boolean(parent.querySelector?.('[data-markdown-root], [data-testid="planner-response-text"], [data-testid="agent-response"], [data-testid="user-input-step"]'));
            if (parentHasContent) break;
            const elemKids = [...(parent.children || [])].filter(c => !c.getAttribute?.(ROW_ATTR));
            if (elemKids.length === 1) {
              footerRow = parent;
              continue;
            }
            break;
          }
          const parent = footerRow.parentElement;
          if (parent && parent !== doc.body && parent !== doc.documentElement && !isHorizontalFlexRow(parent)) {
            return { parent, afterNode: footerRow };
          }
        }
        // If the latest agent-response does not have its completed footer action bar yet (still streaming),
        // return null so chips wait until the turn finishes instead of mounting prematurely.
        return null;
      }

      // 2. Fallback: generic response footer selectors
      const footerSelectors = [
        '[data-testid="response-footer"]',
        '[data-testid="message-actions"]',
        '[data-testid="assistant-actions"]'
      ];
      for (const sel of footerSelectors) {
        const list = [...view.querySelectorAll(sel)].filter(el => !isExcludedMessageAncestor(el) && isElementVisible(el));
        if (list.length) {
          const node = list[list.length - 1];
          if (node.parentElement) return { parent: node.parentElement, afterNode: node };
        }
      }

      const msgEls = [...view.querySelectorAll('[data-testid="assistant-message"], [data-testid="model-response"], [data-message-author="assistant"]')]
        .filter(el => !isExcludedMessageAncestor(el) && isElementVisible(el));
      if (msgEls.length) {
        const last = msgEls[msgEls.length - 1];
        if (last.parentElement) return { parent: last.parentElement, afterNode: last };
      }
      return null;
    }

    function ensurePopover() {
      if (popoverEl && popoverEl.isConnected) return popoverEl;
      popoverEl = doc.getElementById?.(POP_ID) || null;
      if (!popoverEl) {
        popoverEl = doc.createElement('div');
        popoverEl.id = POP_ID;
        popoverEl.setAttribute('role', 'tooltip');
        popoverEl.setAttribute('data-testid', 'ptmod-followup-popover');
        (doc.body || doc.documentElement)?.appendChild(popoverEl);
      }
      return popoverEl;
    }

    function hidePopover() {
      popoverOwner = null;
      if (!popoverEl) return;
      popoverEl.removeAttribute('data-visible');
      popoverEl.style.left = '-9999px';
      popoverEl.style.top = '-9999px';
    }

    function showPopover(chipEl, fullPrompt) {
      if (!chipEl || !fullPrompt) return;
      const pop = ensurePopover();
      popoverOwner = chipEl;
      pop.textContent = fullPrompt;
      pop.style.left = '0px';
      pop.style.top = '0px';
      pop.setAttribute('data-visible', 'true');

      try {
        const chipRect = chipEl.getBoundingClientRect();
        const popRect = pop.getBoundingClientRect();
        const vw = win?.innerWidth || 1280;
        const vh = win?.innerHeight || 800;
        const margin = 12;
        const gap = 8;

        // Left-aligned with the hovered chip, clamped to viewport right edge
        let left = chipRect.left;
        const width = popRect.width || Math.min(360, vw - margin * 2);
        if (left + width > vw - margin) {
          left = Math.max(margin, vw - margin - width);
        }
        if (left < margin) left = margin;

        // Prefer above the chip; flip below if insufficient space
        const height = popRect.height || 64;
        let top = chipRect.top - height - gap;
        if (top < margin) {
          top = Math.min(vh - margin - height, chipRect.bottom + gap);
        }

        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
      } catch {}
    }

    function removeExistingRows() {
      hidePopover();
      try {
        const rows = doc.querySelectorAll(`[${ROW_ATTR}]`);
        for (const r of rows) r.remove();
      } catch {}
    }

    function renderChipsRow(convId, turnId, anchor, suggestions) {
      const host = anchor?.parent || anchor?.parentElement;
      const afterNode = anchor && 'afterNode' in anchor ? anchor.afterNode : anchor;
      if (!host) return;
      const existing = doc.querySelector(`[${ROW_ATTR}]`);
      const sig = JSON.stringify({ convId, turnId, loading: isLoading, err: lastErrorMsg, suggestions });

      if (
        existing &&
        existing.getAttribute('data-ptmod-sig') === sig &&
        existing.parentElement === host &&
        (!afterNode || existing.previousElementSibling === afterNode)
      ) {
        return;
      }

      removeExistingRows();
      if (!config.enabled) return;
      if (!suggestions.length && !isLoading) {
        if (!isConfigReady()) return;
      }

      const row = doc.createElement('div');
      row.setAttribute(ROW_ATTR, '1');
      row.setAttribute('data-testid', 'ptmod-followup-row');
      row.setAttribute('data-ptmod-conv', convId);
      row.setAttribute('data-ptmod-turn', turnId);
      row.setAttribute('data-ptmod-sig', sig);

      for (const item of suggestions) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ptmod-followup-chip';
        btn.setAttribute('data-testid', 'ptmod-followup-chip');
        if (activeAppliedConvId === convId && activeAppliedPrompt === item.prompt) {
          btn.setAttribute('data-active', 'true');
        }

        const icon = doc.createElement('span');
        icon.className = 'ptmod-followup-chip-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = '↳';

        const label = doc.createElement('span');
        label.className = 'ptmod-followup-chip-label';
        label.textContent = item.title;

        btn.appendChild(icon);
        btn.appendChild(label);

        btn.addEventListener('mouseenter', () => showPopover(btn, item.prompt));
        btn.addEventListener('focus', () => showPopover(btn, item.prompt));
        btn.addEventListener('mouseleave', () => { if (popoverOwner === btn) hidePopover(); });
        btn.addEventListener('blur', () => { if (popoverOwner === btn) hidePopover(); });
        btn.addEventListener('click', ev => {
          ev.preventDefault();
          ev.stopPropagation();
          hidePopover();
          if (fillComposerText(item.prompt)) {
            activeAppliedPrompt = item.prompt;
            activeAppliedConvId = convId;
            for (const other of row.querySelectorAll('.ptmod-followup-chip')) {
              other.removeAttribute('data-active');
            }
            btn.setAttribute('data-active', 'true');
          }
        });

        row.appendChild(btn);
      }

      // Refresh / trigger button
      const refreshBtn = doc.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'ptmod-followup-refresh';
      refreshBtn.setAttribute('data-testid', 'ptmod-followup-refresh');
      refreshBtn.setAttribute('aria-label', config.language === 'en' ? 'Refresh follow-up suggestions' : '换一组追问建议');
      refreshBtn.title = (lastErrorMsg && !suggestions.length)
        ? (config.language === 'en'
            ? `Last error: ${lastErrorMsg} (click to retry)`
            : `上次生成失败：${lastErrorMsg}（点击重试）`)
        : (config.language === 'en' ? 'Refresh follow-up suggestions' : '换一组追问建议');
      if (isLoading) refreshBtn.setAttribute('data-loading', 'true');
      refreshBtn.textContent = '↻';
      refreshBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        hidePopover();
        void triggerGenerate({ force: true });
      });
      row.appendChild(refreshBtn);

      if (afterNode && afterNode.parentElement === host) {
        if (typeof afterNode.insertAdjacentElement === 'function') {
          afterNode.insertAdjacentElement('afterend', row);
        } else if (typeof host.insertBefore === 'function') {
          host.insertBefore(row, afterNode.nextSibling || null);
        } else {
          host.appendChild(row);
        }
      } else {
        host.appendChild(row);
      }
    }

    async function triggerGenerate({ force = false } = {}) {
      if (disposed || !isConfigReady()) return;
      const convId = currentConversationId();
      if (!convId || isConversationBusy(convId)) return;
      const { turns, firstUserGoal, totalTurns, turnId, anchor } = extractVisibleTurns();
      if (!turns.length || !turnId || !anchor) return;

      const cacheKey = `${convId}::${turnId}`;
      const prevCards = getCachedSuggestions(cacheKey);
      if (!force && prevCards.length) {
        renderChipsRow(convId, turnId, anchor, prevCards);
        return;
      }

      const seq = ++activeReqSeq;
      isLoading = true;
      lastErrorMsg = '';
      renderChipsRow(convId, turnId, anchor, prevCards);

      const excludeTexts = [];
      const ghost = readPowertoolsInlineGhost();
      if (ghost) excludeTexts.push(ghost);
      if (force) {
        for (const c of prevCards) excludeTexts.push(c.prompt);
      }

      try {
        const rpcTimeoutMs = Math.max(30000, (Number(config.timeoutMs) || 45000) + 15000);
        const res = await request('followup.generate', {
          conversationId: convId,
          turnId,
          turns,
          ...(firstUserGoal ? { firstUserGoal } : {}),
          ...(Number.isInteger(totalTurns) && totalTurns > 0 ? { totalTurns } : {}),
          excludeTexts,
          force
        }, rpcTimeoutMs);
        if (disposed || seq !== activeReqSeq || currentConversationId() !== convId) return;
        isLoading = false;
        if (isConversationBusy(convId)) {
          prevRunning = true;
          removeExistingRows();
          startBusyPoll();
          return;
        }
        if (res?.ok && Array.isArray(res.suggestions) && res.suggestions.length) {
          lastErrorMsg = '';
          setCachedSuggestions(cacheKey, res.suggestions);
          const fresh = extractVisibleTurns();
          const effectiveTurnId = fresh.turnId || turnId;
          if (effectiveTurnId !== turnId) {
            setCachedSuggestions(`${convId}::${effectiveTurnId}`, res.suggestions);
          }
          lastTurnId = effectiveTurnId;
          seenTurnId = effectiveTurnId;
          renderChipsRow(convId, effectiveTurnId, fresh.anchor || anchor, res.suggestions);
        } else {
          lastErrorMsg = String(res?.error || res?.code || 'Generation failed');
          const fresh = extractVisibleTurns();
          renderChipsRow(convId, fresh.turnId || turnId, fresh.anchor || anchor, prevCards);
        }
      } catch (err) {
        if (disposed || seq !== activeReqSeq) return;
        isLoading = false;
        lastErrorMsg = String(err?.message || 'Host RPC error');
        if (isConversationBusy(convId)) {
          prevRunning = true;
          removeExistingRows();
          startBusyPoll();
          return;
        }
        const fresh = extractVisibleTurns();
        if (fresh.anchor) renderChipsRow(convId, fresh.turnId || turnId, fresh.anchor, prevCards);
      }
    }

    function sync() {
      if (disposed) return;
      ensureStyles();
      ensureObserver();
      if (!config.enabled) {
        stopBusyPoll();
        removeExistingRows();
        return;
      }

      const convId = currentConversationId();
      if (convId !== currentConvId) {
        // Strict cross-conversation isolation: clear immediately on route switch
        currentConvId = convId;
        lastTurnId = '';
        seenTurnId = '';
        lastErrorMsg = '';
        prevRunning = false;
        pendingCompletionConvId = '';
        pendingCompletionAt = 0;
        isLoading = false;
        activeReqSeq++;
        clearTimeout(dwellTimer);
        dwellTimer = null;
        stopBusyPoll();
        removeExistingRows();
      }

      if (!convId) {
        stopBusyPoll();
        return;
      }

      const running = isConversationBusy(convId);
      const justCompleted = prevRunning && !running;
      prevRunning = running;

      if (running) {
        clearTimeout(dwellTimer);
        dwellTimer = null;
        pendingCompletionConvId = '';
        pendingCompletionAt = 0;
        if (isLoading) {
          isLoading = false;
          activeReqSeq++;
        }
        removeExistingRows();
        startBusyPoll();
        return;
      }

      stopBusyPoll();

      if (justCompleted) {
        // Preserve completion signal across delayed footer rendering (next frame / MutationObserver tick)
        pendingCompletionConvId = convId;
        pendingCompletionAt = Date.now();
      }

      const { turns, turnId, anchor } = extractVisibleTurns();
      if (!anchor || !turnId) {
        removeExistingRows();
        return;
      }

      const cacheKey = `${convId}::${turnId}`;
      const cached = getCachedSuggestions(cacheKey);
      renderChipsRow(convId, turnId, anchor, cached);

      const hasPendingCompletion = Boolean(
        pendingCompletionConvId === convId &&
        Date.now() - pendingCompletionAt <= COMPLETION_GRACE_MS
      );
      if (hasPendingCompletion && turns.length) {
        pendingCompletionConvId = '';
        pendingCompletionAt = 0;
        lastTurnId = turnId;
        seenTurnId = turnId;
        void triggerGenerate({ force: false });
        return;
      }

      if (config.triggerMode === 'on-reply-complete') {
        if (!seenTurnId) {
          seenTurnId = turnId;
        } else if (turnId !== seenTurnId && turnId !== lastTurnId && isConfigReady() && !cached.length && !isLoading && turns.length) {
          seenTurnId = turnId;
          lastTurnId = turnId;
          void triggerGenerate({ force: false });
          return;
        }
      }

      if (config.triggerMode === 'on-visit' && isConfigReady() && !cached.length && !isLoading && turnId !== lastTurnId && turns.length) {
        lastTurnId = turnId;
        seenTurnId = turnId;
        clearTimeout(dwellTimer);
        dwellTimer = setTimeout(() => {
          dwellTimer = null;
          if (!disposed && currentConversationId() === convId && !isConversationBusy(convId)) {
            void triggerGenerate({ force: false });
          }
        }, 350);
      }
    }

    function scheduleSync() {
      if (disposed) return;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        sync();
      }, 120);
    }

    function applyConfig(next) {
      if (!next || typeof next !== 'object') return;
      const prevModel = `${config.protocol}|${config.baseUrl}|${config.model}|${config.reasoningEffort || ''}|${config.language}`;
      config = { ...config, ...next };
      const nextModel = `${config.protocol}|${config.baseUrl}|${config.model}|${config.reasoningEffort || ''}|${config.language}`;
      if (prevModel !== nextModel) {
        cacheByConvTurn.clear();
        lastTurnId = '';
      }
      scheduleSync();
    }

    async function refreshConfig() {
      try {
        const res = await request('followup.getConfig', {});
        if (disposed || !res?.ok || !res.config) return;
        applyConfig(res.config);
      } catch {}
    }

    function onDomReady() {
      if (disposed) return;
      ensureStyles();
      ensureObserver();
      void refreshConfig();
      scheduleSync();
    }

    function onResume() {
      if (disposed || doc.hidden) return;
      ensureStyles();
      ensureObserver();
      void refreshConfig();
      scheduleSync();
    }

    ensureStyles();
    ensureObserver();

    const sigOpt = ac ? { signal: ac.signal, capture: true } : true;
    const opt = ac ? { signal: ac.signal } : false;
    doc.addEventListener('scroll', hidePopover, sigOpt);
    doc.addEventListener('keydown', hidePopover, sigOpt);
    doc.addEventListener('visibilitychange', onResume, opt);
    win?.addEventListener?.('resize', hidePopover, opt);
    win?.addEventListener?.('popstate', scheduleSync, opt);
    win?.addEventListener?.('focus', onResume, opt);
    if (doc.readyState === 'loading' || !doc.body) {
      doc.addEventListener('DOMContentLoaded', onDomReady, ac ? { once: true, signal: ac.signal } : { once: true });
    }

    void refreshConfig();
    scheduleSync();
    configPollTimer = setInterval(() => {
      if (doc.hidden) return;
      ensureStyles();
      ensureObserver();
      void refreshConfig();
      sync();
    }, 10000);

    return {
      version: CLIENT_VERSION,
      isHealthy,
      sync,
      refreshConfig,
      triggerGenerate,
      cacheSize: () => cacheByConvTurn.size,
      updateConfig(next) {
        applyConfig(next);
      },
      dispose() {
        disposed = true;
        clearTimeout(syncTimer);
        clearTimeout(dwellTimer);
        stopBusyPoll();
        clearInterval(configPollTimer);
        observer?.disconnect?.();
        observer = null;
        observedBody = null;
        ac?.abort?.();
        removeExistingRows();
        popoverEl?.remove?.();
        doc.getElementById?.(STYLE_ID)?.remove?.();
      }
    };
  }

  globalThis.__ptmodCreateFollowupCards = createFollowupCardsController;

  // Auto-boot when injected by our CDP sidecar host
  if (typeof globalThis.__ptmodFollowupHost === 'function' && typeof document !== 'undefined') {
    try { globalThis.__ptmodFollowupCards?.dispose?.(); } catch {}
    let nextId = 1;
    const pending = new Map();

    globalThis.__ptmodFollowupReceive = (id, reply) => {
      const entry = pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve(reply);
    };

    const request = (method, params = {}, timeoutMs = 25000) => new Promise((resolve, reject) => {
      const id = `f${nextId++}`;
      const effectiveTimeout = Math.min(180000, Math.max(10000, Number(timeoutMs) || 25000));
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Host RPC timeout'));
      }, effectiveTimeout);
      pending.set(id, { resolve, reject, timer });
      try {
        globalThis.__ptmodFollowupHost(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });

    const controller = createFollowupCardsController({ request });
    const origDispose = controller.dispose;
    controller.dispose = () => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('Follow-up cards controller disposed'));
      }
      pending.clear();
      origDispose();
    };
    globalThis.__ptmodFollowupCards = controller;
  }
})();
