(() => {
  'use strict';

  const STYLE_ID = 'ptmod-followup-style';
  const ROW_ATTR = 'data-ptmod-followup-row';
  const POP_ID = 'ptmod-followup-tip-pop';

  const STYLES = `
.${ROW_ATTR}, [data-testid="ptmod-followup-row"] {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  margin-bottom: 2px;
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

    if (!doc) return { dispose() {} };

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

    const cacheByConvTurn = new Map(); // `${convId}::${turnId}` -> suggestions[]
    let currentConvId = '';
    let lastTurnId = '';
    let prevRunning = false;
    let activeAppliedPrompt = '';
    let activeAppliedConvId = '';
    let activeReqSeq = 0;
    let isLoading = false;
    let syncTimer = null;
    let dwellTimer = null;
    let configPollTimer = null;
    let popoverEl = null;
    let popoverOwner = null;
    let observer = null;

    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;

    function ensureStyles() {
      if (doc.getElementById?.(STYLE_ID)) return;
      const head = doc.head || doc.documentElement;
      if (!head) return;
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLES;
      head.appendChild(style);
    }

    function currentConversationId() {
      const path = String(getPathname() || '');
      const m = path.match(/^\/c\/([a-zA-Z0-9_-]{4,128})(?:\/|$)/);
      return m ? m[1] : '';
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
        const ghost = doc.querySelector('.agy-composer-predict-ghost, [data-testid="agy-composer-predict-ghost"]');
        if (!ghost || !isElementVisible(ghost)) return '';
        const text = String(ghost.textContent || '').replace(/\s*Tab\s*$/i, '').trim();
        return text.length >= 3 ? text : '';
      } catch {
        return '';
      }
    }

    function isCurrentTurnRunning() {
      const view = findActiveConversationView();
      if (!view) return false;
      try {
        const stopBtn = view.querySelector('[data-testid="stop-button"], button[aria-label="Stop"], button[aria-label="停止"], button[aria-label="Cancel generation"]');
        if (stopBtn && isElementVisible(stopBtn) && !stopBtn.disabled) return true;
      } catch {}
      return false;
    }

    function extractVisibleTurns() {
      const view = findActiveConversationView();
      if (!view) return { turns: [], turnId: '', anchor: null };

      const userEls = [...view.querySelectorAll('[data-testid="user-message"], [data-message-author="user"], .user-message')].filter(isElementVisible);
      const assistantEls = [...view.querySelectorAll('[data-testid="assistant-message"], [data-testid="model-response"], [data-message-author="assistant"], [data-testid="response-footer"], .assistant-message')].filter(isElementVisible);

      // Broader structural fallback for Antigravity conversation turn groups
      let turns = [];
      if (userEls.length || assistantEls.length) {
        const maxLen = Math.max(userEls.length, assistantEls.length);
        for (let i = Math.max(0, maxLen - 3); i < maxLen; i++) {
          const u = userEls[i] ? String(userEls[i].innerText || userEls[i].textContent || '').trim() : '';
          const a = assistantEls[i] ? String(assistantEls[i].innerText || assistantEls[i].textContent || '').trim() : '';
          if (u || a) turns.push({ user: u.slice(0, 700), assistant: a.slice(0, 700) });
        }
      }

      if (!turns.length) {
        const blocks = [...view.querySelectorAll('article, [data-testid*="turn"], [data-testid*="message"]')]
          .filter(el => !isSideQuestionNode(el) && !el.closest?.(`[${ROW_ATTR}]`) && isElementVisible(el))
          .map(el => String(el.innerText || el.textContent || '').trim())
          .filter(t => t.length >= 2);
        if (blocks.length >= 2) {
          turns.push({
            user: blocks[blocks.length - 2].slice(0, 700),
            assistant: blocks[blocks.length - 1].slice(0, 700)
          });
        } else if (blocks.length === 1) {
          turns.push({ user: '', assistant: blocks[0].slice(0, 700) });
        }
      }

      const anchor = findLatestReplyFooterAnchor(view);
      const latest = turns[turns.length - 1];
      const turnId = latest && (latest.assistant || latest.user)
        ? `t-${hashText(`${latest.user}\0${latest.assistant}`)}`
        : '';

      return { turns, turnId, anchor };
    }

    function findLatestReplyFooterAnchor(view) {
      if (!view) return null;
      // 1. Prefer the reply action/metadata footer row (pin / copy / thumbs / timestamp)
      const footerSelectors = [
        '[data-testid="response-footer"]',
        '[data-testid="message-actions"]',
        '[data-testid="assistant-actions"]'
      ];
      for (const sel of footerSelectors) {
        const list = [...view.querySelectorAll(sel)].filter(el => !isSideQuestionNode(el) && isElementVisible(el));
        if (list.length) return list[list.length - 1];
      }

      // 2. Locate the last feedback/copy button bar inside the active conversation view
      try {
        const buttons = [...view.querySelectorAll('button[aria-label*="Copy"], button[aria-label*="复制"], button[aria-label*="Good"], button[aria-label*="赞"], button[data-testid*="copy"], button[data-testid*="thumb"]')]
          .filter(el => !isSideQuestionNode(el) && !el.closest?.('.surface-composer-card') && !el.closest?.('[data-testid="agent-input-box"]') && isElementVisible(el));
        if (buttons.length) {
          const lastBtn = buttons[buttons.length - 1];
          const bar = lastBtn.closest('div.flex, div[role="toolbar"]') || lastBtn.parentElement;
          if (bar) return bar;
        }
      } catch {}

      // 3. Fallback to the last assistant message container
      const msgEls = [...view.querySelectorAll('[data-testid="assistant-message"], [data-testid="model-response"], [data-message-author="assistant"]')]
        .filter(el => !isSideQuestionNode(el) && isElementVisible(el));
      return msgEls.length ? msgEls[msgEls.length - 1] : null;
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
      if (!anchor || !anchor.parentElement) return;
      const existing = doc.querySelector(`[${ROW_ATTR}]`);
      const sig = JSON.stringify({ convId, turnId, loading: isLoading, suggestions });

      if (existing && existing.getAttribute('data-ptmod-sig') === sig && existing.previousElementSibling === anchor) {
        return;
      }

      removeExistingRows();
      if (!config.enabled) return;
      if (!suggestions.length && !isLoading) {
        // Still allow a subtle manual trigger icon when configured & idle in on-reply-complete mode
        if (!config.hasApiKey || !config.model) return;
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
      refreshBtn.title = config.language === 'en' ? 'Refresh follow-up suggestions' : '换一组追问建议';
      if (isLoading) refreshBtn.setAttribute('data-loading', 'true');
      refreshBtn.textContent = '↻';
      refreshBtn.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        hidePopover();
        void triggerGenerate({ force: true });
      });
      row.appendChild(refreshBtn);

      anchor.insertAdjacentElement('afterend', row);
    }

    async function triggerGenerate({ force = false } = {}) {
      if (disposed || !config.enabled || !config.hasApiKey || !config.model) return;
      const convId = currentConversationId();
      if (!convId || isCurrentTurnRunning()) return;
      const { turns, turnId, anchor } = extractVisibleTurns();
      if (!turns.length || !turnId || !anchor) return;

      const cacheKey = `${convId}::${turnId}`;
      const prevCards = cacheByConvTurn.get(cacheKey) || [];
      if (!force && prevCards.length) {
        renderChipsRow(convId, turnId, anchor, prevCards);
        return;
      }

      const seq = ++activeReqSeq;
      isLoading = true;
      renderChipsRow(convId, turnId, anchor, prevCards);

      const excludeTexts = [];
      const ghost = readPowertoolsInlineGhost();
      if (ghost) excludeTexts.push(ghost);
      if (force) {
        for (const c of prevCards) excludeTexts.push(c.prompt);
      }

      try {
        const res = await request('followup.generate', {
          conversationId: convId,
          turnId,
          turns,
          excludeTexts,
          force
        });
        if (disposed || seq !== activeReqSeq || currentConversationId() !== convId) return;
        isLoading = false;
        if (res?.ok && Array.isArray(res.suggestions) && res.suggestions.length) {
          cacheByConvTurn.set(cacheKey, res.suggestions);
          const fresh = extractVisibleTurns();
          renderChipsRow(convId, fresh.turnId || turnId, fresh.anchor || anchor, res.suggestions);
        } else {
          const fresh = extractVisibleTurns();
          renderChipsRow(convId, fresh.turnId || turnId, fresh.anchor || anchor, prevCards);
        }
      } catch {
        if (disposed || seq !== activeReqSeq) return;
        isLoading = false;
        const fresh = extractVisibleTurns();
        if (fresh.anchor) renderChipsRow(convId, fresh.turnId || turnId, fresh.anchor, prevCards);
      }
    }

    function sync() {
      if (disposed) return;
      if (!config.enabled) {
        removeExistingRows();
        return;
      }

      const convId = currentConversationId();
      if (convId !== currentConvId) {
        // Strict cross-conversation isolation: clear immediately on route switch
        currentConvId = convId;
        lastTurnId = '';
        prevRunning = false;
        isLoading = false;
        activeReqSeq++;
        clearTimeout(dwellTimer);
        dwellTimer = null;
        removeExistingRows();
      }

      if (!convId) return;

      const running = isCurrentTurnRunning();
      const justCompleted = prevRunning && !running;
      prevRunning = running;

      if (running) {
        removeExistingRows();
        return;
      }

      const { turns, turnId, anchor } = extractVisibleTurns();
      if (!anchor || !turnId) return;

      const cacheKey = `${convId}::${turnId}`;
      const cached = cacheByConvTurn.get(cacheKey) || [];
      renderChipsRow(convId, turnId, anchor, cached);

      if (justCompleted && turns.length) {
        lastTurnId = turnId;
        void triggerGenerate({ force: false });
        return;
      }

      if (config.triggerMode === 'on-visit' && !cached.length && !isLoading && turnId !== lastTurnId && turns.length) {
        lastTurnId = turnId;
        clearTimeout(dwellTimer);
        dwellTimer = setTimeout(() => {
          dwellTimer = null;
          if (!disposed && currentConversationId() === convId && !isCurrentTurnRunning()) {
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

    async function refreshConfig() {
      try {
        const res = await request('followup.getConfig', {});
        if (disposed || !res?.ok || !res.config) return;
        const prevModel = `${config.protocol}|${config.baseUrl}|${config.model}|${config.language}`;
        config = { ...config, ...res.config };
        const nextModel = `${config.protocol}|${config.baseUrl}|${config.model}|${config.language}`;
        if (prevModel !== nextModel) {
          cacheByConvTurn.clear();
          lastTurnId = '';
        }
        scheduleSync();
      } catch {}
    }

    ensureStyles();

    const sigOpt = ac ? { signal: ac.signal, capture: true } : true;
    doc.addEventListener('scroll', hidePopover, sigOpt);
    doc.addEventListener('keydown', hidePopover, sigOpt);
    win?.addEventListener?.('resize', hidePopover, ac ? { signal: ac.signal } : false);
    win?.addEventListener?.('popstate', scheduleSync, ac ? { signal: ac.signal } : false);

    if (typeof MutationObserver !== 'undefined' && doc.body) {
      observer = new MutationObserver(mutations => {
        for (const m of mutations) {
          if (m.target?.closest?.(`[${ROW_ATTR}]`) || m.target?.id === POP_ID) continue;
          scheduleSync();
          return;
        }
      });
      observer.observe(doc.body, { childList: true, subtree: true });
    }

    void refreshConfig();
    scheduleSync();
    configPollTimer = setInterval(() => {
      void refreshConfig();
      sync();
    }, 3000);

    return {
      sync,
      refreshConfig,
      triggerGenerate,
      updateConfig(next) {
        config = { ...config, ...next };
        scheduleSync();
      },
      dispose() {
        disposed = true;
        clearTimeout(syncTimer);
        clearTimeout(dwellTimer);
        clearInterval(configPollTimer);
        observer?.disconnect?.();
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

    const request = (method, params = {}) => new Promise((resolve, reject) => {
      const id = `f${nextId++}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Host RPC timeout'));
      }, 25000);
      pending.set(id, { resolve, reject, timer });
      try {
        globalThis.__ptmodFollowupHost(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });

    globalThis.__ptmodFollowupCards = createFollowupCardsController({ request });
  }
})();
