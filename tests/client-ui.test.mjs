import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

function createMiniDom() {
  class MiniElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.attrs = new Map();
      this.style = {};
      this.children = [];
      this.parentElement = null;
      this.listeners = new Map();
      this._textContent = '';
      this.id = '';
      this.className = '';
      this.isConnected = true;
      this._rect = { left: 120, top: 300, width: 140, height: 28, bottom: 328, right: 260 };
    }
    get textContent() {
      if (this.children.length) return this.children.map(c => c.textContent).join('');
      return this._textContent;
    }
    set textContent(v) {
      this._textContent = String(v ?? '');
      this.children = [];
    }
    get innerText() { return this.textContent; }
    setAttribute(k, v) {
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertAdjacentElement(pos, el) {
      if (pos === 'afterend' && this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        el.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1, 0, el);
      }
      return el;
    }
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
      this.isConnected = false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, ev = {}) {
      const e = { preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of this.listeners.get(type) || []) fn(e);
    }
    dispatchEvent() {}
    focus() {}
    getBoundingClientRect() { return this._rect; }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    matches(sel) {
      const parts = String(sel).split(',').map(s => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (p.startsWith('.') && this.className.split(/\s+/).includes(p.slice(1))) return true;
        const m = p.match(/^([a-zA-Z0-9_-]+)?\[([^=\]*]+)(\*?=)"?([^"\]]*)"?\]$/) || p.match(/^([a-zA-Z0-9_-]+)?\[([^=\]]+)\]$/);
        if (m) {
          const tag = m[1];
          if (tag && this.tagName !== tag.toUpperCase()) continue;
          const attr = m[2];
          const op = m[3];
          const expected = m[4];
          const val = this.getAttribute(attr);
          if (val === null) continue;
          if (!op) return true;
          if (op === '=' && val === expected) return true;
          if (op === '*=' && val.includes(expected)) return true;
        }
      }
      return false;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (matchesCompound(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  function matchesCompound(el, selector) {
    const groups = String(selector).split(',').map(s => s.trim()).filter(Boolean);
    for (const g of groups) {
      const tokens = g.split(/\s+/);
      const last = tokens[tokens.length - 1];
      if (!el.matches(last)) continue;
      if (tokens.length === 1) return true;
      let ancestor = el.parentElement;
      let matchedParent = false;
      while (ancestor) {
        if (ancestor.matches(tokens[0])) { matchedParent = true; break; }
        ancestor = ancestor.parentElement;
      }
      if (matchedParent) return true;
    }
    return false;
  }

  const root = new MiniElement('html');
  const head = new MiniElement('head');
  const body = new MiniElement('body');
  root.appendChild(head);
  root.appendChild(body);

  const docListeners = new Map();
  const doc = {
    head,
    body,
    documentElement: root,
    createElement: tag => new MiniElement(tag),
    getElementById: id => {
      const stack = [head, body];
      while (stack.length) {
        const n = stack.pop();
        if (n.id === id) return n;
        for (const c of n.children) stack.push(c);
      }
      return null;
    },
    querySelectorAll: sel => root.querySelectorAll(sel),
    querySelector: sel => root.querySelector(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchDoc(type) {
      for (const fn of docListeners.get(type) || []) fn({});
    }
  };

  return { doc, MiniElement };
}

test('client-ui mounts 3 chips below footer, aligns popover left, fills composer on click, and clears on switch', async () => {
  const { doc } = createMiniDom();
  const view = doc.createElement('div');
  view.setAttribute('data-testid', 'conversation-view');

  const userMsg = doc.createElement('div');
  userMsg.setAttribute('data-testid', 'user-message');
  userMsg.textContent = 'Check relay status';

  const asstMsg = doc.createElement('div');
  asstMsg.setAttribute('data-testid', 'assistant-message');
  asstMsg.textContent = 'Relay is connected.';

  const footer = doc.createElement('div');
  footer.setAttribute('data-testid', 'response-footer');
  footer.textContent = '1m ago';

  const inputBox = doc.createElement('div');
  inputBox.setAttribute('data-testid', 'agent-input-box');
  const composer = doc.createElement('div');
  composer.setAttribute('contenteditable', 'true');
  inputBox.appendChild(composer);

  view.appendChild(userMsg);
  view.appendChild(asstMsg);
  view.appendChild(footer);
  view.appendChild(inputBox);
  doc.body.appendChild(view);

  let pathname = '/c/conv-alpha';
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { get pathname() { return pathname; } },
    addEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    getPathname: () => pathname,
    initialConfig: { enabled: true, hasApiKey: true, model: 'test-model', triggerMode: 'on-reply-complete' },
    async request(method) {
      if (method === 'followup.getConfig') {
        return { ok: true, config: { enabled: true, hasApiKey: true, model: 'test-model', triggerMode: 'on-reply-complete' } };
      }
      if (method === 'followup.generate') {
        return {
          ok: true,
          suggestions: [
            { title: 'Verify logs', prompt: 'Please inspect the latest relay logs.' },
            { title: 'Test mobile', prompt: 'Help me test connectivity from mobile.' },
            { title: 'Setup fallback', prompt: 'Configure a backup tunnel endpoint.' }
          ]
        };
      }
      return { ok: false };
    }
  });

  try {
    await controller.triggerGenerate({ force: false });

    const row = doc.querySelector('[data-testid="ptmod-followup-row"]');
    assert.ok(row, 'follow-up row should mount');
    assert.equal(row.previousElementSibling, footer, 'row must mount directly after response footer');

    const chips = row.querySelectorAll('[data-testid="ptmod-followup-chip"]');
    assert.equal(chips.length, 3);

    // Hover opens left-aligned popover
    chips[1]._rect = { left: 260, top: 320, width: 110, height: 28, bottom: 348, right: 370 };
    chips[1].dispatch('mouseenter');
    const pop = doc.getElementById('ptmod-followup-tip-pop');
    assert.equal(pop.getAttribute('data-visible'), 'true');
    assert.equal(pop.textContent, 'Help me test connectivity from mobile.');
    assert.equal(pop.style.left, '260px');

    // Scroll hides popover
    doc.dispatchDoc('scroll');
    assert.equal(pop.getAttribute('data-visible'), null);

    // Click fills composer
    chips[0].dispatch('click');
    assert.equal(composer.textContent, 'Please inspect the latest relay logs.');
    assert.equal(chips[0].getAttribute('data-active'), 'true');

    // Switch conversation clears old chips immediately
    pathname = '/c/conv-beta';
    controller.sync();
    const rowAfterSwitch = doc.querySelector('[data-testid="ptmod-followup-row"]');
    const chipsAfterSwitch = rowAfterSwitch ? rowAfterSwitch.querySelectorAll('[data-testid="ptmod-followup-chip"]') : [];
    assert.equal(chipsAfterSwitch.length, 0);
  } finally {
    controller.dispose();
  }
});

test('client-ui supports real Antigravity 2.39 user-input-step, agent-response footer bar, and Powertools ghost exclusion', async () => {
  const { doc } = createMiniDom();
  const view = doc.createElement('div');
  view.setAttribute('data-testid', 'conversation-view');

  const userStep = doc.createElement('div');
  userStep.setAttribute('data-testid', 'user-input-step');
  const userBubble = doc.createElement('div');
  userBubble.setAttribute('data-testid', 'user-message-bubble');
  userBubble.textContent = '帮我排查代理延迟问题';
  userStep.appendChild(userBubble);

  const respWrap = doc.createElement('div');
  const agentResp = doc.createElement('div');
  agentResp.setAttribute('data-testid', 'agent-response');
  const progressMd = doc.createElement('div');
  progressMd.setAttribute('data-markdown-root', 'true');
  progressMd.textContent = '我先帮你查一下代理配置。';
  const toolBox = doc.createElement('div');
  toolBox.setAttribute('data-testid', 'tool-group-collapsible');
  const toolNoiseMd = doc.createElement('div');
  toolNoiseMd.setAttribute('data-markdown-root', 'true');
  toolNoiseMd.textContent = 'NOISE_TOOL_OUTPUT_SHOULD_SKIP';
  toolBox.appendChild(toolNoiseMd);
  const md = doc.createElement('div');
  md.setAttribute('data-markdown-root', 'true');
  md.textContent = '已定位到路由规则触发了二次 DNS 解析。需要直接改配置吗？';
  agentResp.appendChild(progressMd);
  agentResp.appendChild(toolBox);
  agentResp.appendChild(md);

  const actionRow = doc.createElement('div');
  actionRow.style.display = 'flex';
  const copyBtn = doc.createElement('button');
  copyBtn.setAttribute('aria-label', '复制');
  actionRow.appendChild(copyBtn);

  respWrap.appendChild(agentResp);
  respWrap.appendChild(actionRow);

  const ghostBox = doc.createElement('div');
  ghostBox.setAttribute('data-testid', 'agy-composer-ghost-text');
  ghostBox.setAttribute('data-agy-ghost-phase', 'ready');
  const ghostLabel = doc.createElement('span');
  ghostLabel.className = 'agy-beta-ghost-label';
  ghostLabel.textContent = '请帮我直接修改配置文件';
  ghostBox.appendChild(ghostLabel);

  view.appendChild(userStep);
  view.appendChild(respWrap);
  view.appendChild(ghostBox);
  doc.body.appendChild(view);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/c/conv-agy-239' },
    addEventListener() {},
    getComputedStyle: el => ({
      display: el.style?.display || 'block',
      flexDirection: 'row',
      visibility: 'visible',
      opacity: '1'
    }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  let capturedParams = null;
  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    getPathname: () => '/c/conv-agy-239',
    initialConfig: { enabled: true, hasApiKey: true, model: 'auto/deepseek-v4-pro', triggerMode: 'on-reply-complete' },
    async request(method, params) {
      if (method === 'followup.getConfig') {
        return { ok: true, config: { enabled: true, hasApiKey: true, model: 'auto/deepseek-v4-pro', triggerMode: 'on-reply-complete' } };
      }
      if (method === 'followup.generate') {
        capturedParams = params;
        return {
          ok: true,
          suggestions: [
            { title: '测试直连延迟', prompt: '帮我测一下直连与代理节点的延迟对比' },
            { title: '检查 DNS 缓存', prompt: '查看当前 DNS 缓存和上游服务器配置' },
            { title: '导出诊断报告', prompt: '把刚才的排查结论整理成排查清单' }
          ]
        };
      }
      return { ok: false };
    }
  });

  try {
    await controller.triggerGenerate({ force: false });
    assert.ok(capturedParams, 'generate RPC must fire on Antigravity 2.39 DOM');
    assert.equal(capturedParams.turns.length, 1);
    assert.match(capturedParams.turns[0].user, /代理延迟/);
    assert.match(capturedParams.turns[0].assistant, /DNS 解析/);
    assert.match(capturedParams.turns[0].assistant, /需要直接改配置吗/);
    assert.equal(capturedParams.turns[0].assistant.includes('NOISE_TOOL_OUTPUT_SHOULD_SKIP'), false);
    assert.deepEqual([...capturedParams.excludeTexts], ['请帮我直接修改配置文件']);

    const row = doc.querySelector('[data-testid="ptmod-followup-row"]');
    assert.ok(row, 'chips row must mount');
    assert.equal(row.previousElementSibling, actionRow, 'chips row must mount directly after copy/action flex row');

    // When a new user turn arrives (no completed reply footer yet), old chips must be cleared immediately
    const nextUserStep = doc.createElement('div');
    nextUserStep.setAttribute('data-testid', 'user-input-step');
    nextUserStep.textContent = '继续下一步';
    view.appendChild(nextUserStep);
    controller.sync();
    assert.equal(doc.querySelector('[data-testid="ptmod-followup-row"]'), null, 'old chips must clear when new turn starts');
  } finally {
    controller.dispose();
  }
});

test('client-ui preserves completion trigger when reply footer mounts one tick after stop button disappears and hides dead refresh when unready', async () => {
  const { doc } = createMiniDom();
  const view = doc.createElement('div');
  view.setAttribute('data-testid', 'conversation-view');

  const userStep = doc.createElement('div');
  userStep.setAttribute('data-testid', 'user-input-step');
  userStep.textContent = '执行构建';

  const respWrap = doc.createElement('div');
  const agentResp = doc.createElement('div');
  agentResp.setAttribute('data-testid', 'agent-response');
  agentResp.textContent = '构建已完成。';
  respWrap.appendChild(agentResp);

  const stopBtn = doc.createElement('button');
  stopBtn.setAttribute('data-testid', 'stop-button');
  view.appendChild(userStep);
  view.appendChild(respWrap);
  view.appendChild(stopBtn);
  doc.body.appendChild(view);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/c/conv-delayed-footer' },
    addEventListener() {},
    getComputedStyle: el => ({
      display: el.style?.display || 'block',
      flexDirection: 'row',
      visibility: 'visible',
      opacity: '1'
    }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  let genCount = 0;
  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    getPathname: () => '/c/conv-delayed-footer',
    initialConfig: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' },
    async request(method) {
      if (method === 'followup.getConfig') {
        return { ok: true, config: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' } };
      }
      if (method === 'followup.generate') {
        genCount++;
        return {
          ok: true,
          suggestions: [
            { title: '运行测试', prompt: '现在帮我跑一遍全量测试' },
            { title: '检查产物', prompt: '核对一下打包产物体积' },
            { title: '发布版本', prompt: '准备打 tag 并发布新版' }
          ]
        };
      }
      return { ok: false };
    }
  });

  try {
    // Tick 1: turn is running
    controller.sync();
    assert.equal(genCount, 0);

    // Tick 2: stop button disappears, but footer action row hasn't mounted yet
    stopBtn.remove();
    controller.sync();
    assert.equal(genCount, 0);

    // Tick 3: footer action row arrives 1 frame later -> pending completion must still trigger generation!
    const actionRow = doc.createElement('div');
    actionRow.style.display = 'flex';
    const copyBtn = doc.createElement('button');
    copyBtn.setAttribute('aria-label', '复制');
    actionRow.appendChild(copyBtn);
    respWrap.appendChild(actionRow);
    controller.sync();
    await new Promise(r => setImmediate(r));
    assert.equal(genCount, 1);

    // When config is not ready (remote endpoint missing API key), no dead refresh row should render
    controller.dispose();
    const unreadyCtrl = sandbox.__ptmodCreateFollowupCards({
      document: doc,
      window: win,
      getPathname: () => '/c/conv-delayed-footer',
      initialConfig: { enabled: true, ready: false, hasApiKey: false, isLoopback: false, model: 'gpt-4o-mini', triggerMode: 'on-reply-complete' },
      async request() {
        return { ok: true, config: { enabled: true, ready: false, hasApiKey: false, isLoopback: false, model: 'gpt-4o-mini', triggerMode: 'on-reply-complete' } };
      }
    });
    try {
      unreadyCtrl.sync();
      assert.equal(doc.querySelector('[data-testid="ptmod-followup-row"]'), null, 'must not render dead refresh button when unready');
    } finally {
      unreadyCtrl.dispose();
    }
  } finally {
    controller.dispose();
  }
});

test('client-ui self-heals from document_start (null head/body) and removed style, and matches package.json version', async () => {
  const { doc, MiniElement } = createMiniDom();
  const realHead = doc.head;
  const realBody = doc.body;
  doc.head = null;
  doc.body = null;
  doc.readyState = 'loading';
  doc.getElementById = id => {
    const stack = [doc.head, doc.body].filter(Boolean);
    while (stack.length) {
      const n = stack.pop();
      if (n.id === id) return n;
      for (const c of n.children) stack.push(c);
    }
    return null;
  };

  const observed = [];
  let disconnects = 0;
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; }
    observe(target) { observed.push(target); }
    disconnect() { disconnects++; }
  }

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/c/conv-boot', search: '' },
    addEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController,
    MutationObserver: FakeMutationObserver
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    initialConfig: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' },
    async request() {
      return { ok: true, config: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' } };
    }
  });

  try {
    assert.equal(controller.version, pkg.version, 'CLIENT_VERSION must match package.json version');
    assert.equal(controller.isHealthy(), false, 'must report unhealthy while head/body do not exist yet');
    assert.equal(observed.length, 0);

    // DOM becomes ready after document_start
    doc.head = realHead;
    doc.body = realBody;
    doc.readyState = 'interactive';
    doc.dispatchDoc('DOMContentLoaded');

    assert.ok(doc.getElementById('ptmod-followup-style'), 'style must mount once DOM is ready');
    assert.equal(observed.length, 1);
    assert.equal(observed[0], realBody);
    assert.equal(controller.isHealthy(), true);

    // If Antigravity/React ever removes our style tag, next sync self-heals it
    doc.getElementById('ptmod-followup-style').remove();
    assert.equal(controller.isHealthy(), false);
    controller.sync();
    assert.ok(doc.getElementById('ptmod-followup-style'));
    assert.equal(controller.isHealthy(), true);

    // If document.body is replaced, sync disconnects old observer and attaches to new body
    const nextBody = new MiniElement('body');
    doc.body = nextBody;
    assert.equal(controller.isHealthy(), false);
    controller.sync();
    assert.equal(disconnects, 1);
    assert.equal(observed[observed.length - 1], nextBody);
    assert.equal(controller.isHealthy(), true);
  } finally {
    controller.dispose();
  }
});

test('client-ui resolves conversationId on Antigravity 2.40 /onboarding redirect & React fiber and detects input-cancel-button', async () => {
  const { doc } = createMiniDom();
  const view = doc.createElement('div');
  view.setAttribute('data-testid', 'conversation-view');

  const userStep = doc.createElement('div');
  userStep.setAttribute('data-testid', 'user-input-step');
  userStep.textContent = '继续排查';

  const respWrap = doc.createElement('div');
  const agentResp = doc.createElement('div');
  agentResp.setAttribute('data-testid', 'agent-response');
  agentResp.textContent = '已完成检查。';
  const actionRow = doc.createElement('div');
  actionRow.style.display = 'flex';
  const copyBtn = doc.createElement('button');
  copyBtn.setAttribute('aria-label', 'Copy');
  actionRow.appendChild(copyBtn);
  respWrap.appendChild(agentResp);
  respWrap.appendChild(actionRow);

  const inputBox = doc.createElement('div');
  inputBox.setAttribute('data-testid', 'agent-input-box');
  const composer = doc.createElement('div');
  composer.setAttribute('contenteditable', 'true');
  const cancelBtn = doc.createElement('button');
  cancelBtn.setAttribute('data-testid', 'input-cancel-button');
  cancelBtn.setAttribute('aria-label', 'Cancel (⌃C)');
  inputBox.appendChild(composer);
  inputBox.appendChild(cancelBtn);

  view.appendChild(userStep);
  view.appendChild(respWrap);
  view.appendChild(inputBox);
  doc.body.appendChild(view);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: {
      pathname: '/onboarding',
      search: '?login=true&redirect=%2Fc%2Fconv-redirect-240%3Fproject%3Doutside-of-project'
    },
    addEventListener() {},
    getComputedStyle: el => ({
      display: el.style?.display || 'block',
      flexDirection: 'row',
      visibility: 'visible',
      opacity: '1'
    }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  const seenConvIds = [];
  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    initialConfig: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' },
    async request(method, params) {
      if (method === 'followup.getConfig') {
        return { ok: true, config: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' } };
      }
      if (method === 'followup.generate') {
        seenConvIds.push(params.conversationId);
        return {
          ok: true,
          suggestions: [
            { title: '验证修复', prompt: '现在帮我验证修复效果' },
            { title: '查看日志', prompt: '看一下最新运行日志' },
            { title: '发布版本', prompt: '发布最新修复版本' }
          ]
        };
      }
      return { ok: false };
    }
  });

  try {
    // 1. Running state detected via Antigravity 2.40 input-cancel-button -> does not mount chips yet
    controller.sync();
    assert.equal(seenConvIds.length, 0);
    assert.equal(doc.querySelector('[data-testid="ptmod-followup-row"]'), null);

    // 2. When input-cancel-button disappears, completion triggers using ?redirect=/c/... fallback
    cancelBtn.remove();
    controller.sync();
    await new Promise(r => setImmediate(r));
    assert.deepEqual(seenConvIds, ['conv-redirect-240']);
    assert.ok(doc.querySelector('[data-testid="ptmod-followup-row"]'));

    // 3. When React fiber exposes an active conversationId (e.g. switched chat while URL stayed on /onboarding),
    //    fiber conversationId takes priority over stale ?redirect=
    inputBox.__reactFiber$test = {
      memoizedProps: {},
      return: { memoizedProps: { conversationId: 'conv-fiber-240' } }
    };
    await controller.triggerGenerate({ force: false });
    assert.deepEqual(seenConvIds, ['conv-redirect-240', 'conv-fiber-240']);
  } finally {
    controller.dispose();
  }
});

test('client-ui forwards firstUserGoal and totalTurns across >3 turns while keeping recent 3-turn window', async () => {
  const { doc } = createMiniDom();
  const view = doc.createElement('div');
  view.setAttribute('data-testid', 'conversation-view');

  const pairs = [
    ['第一轮：请帮我生成给老板看的毛利率汇总表', '好的，我先检查原始表格。'],
    ['第二轮：先修复空行报错', '空行报错已经修复。'],
    ['第三轮：把负数校验也加上', '已加上负数校验。'],
    ['第四轮：重跑脚本看看', '脚本跑完了，18 个文件全部校验通过。']
  ];

  for (let i = 0; i < pairs.length; i++) {
    const userStep = doc.createElement('div');
    userStep.setAttribute('data-testid', 'user-input-step');
    const userBubble = doc.createElement('div');
    userBubble.setAttribute('data-testid', 'user-message-bubble');
    userBubble.textContent = pairs[i][0];
    userStep.appendChild(userBubble);

    const respWrap = doc.createElement('div');
    const agentResp = doc.createElement('div');
    agentResp.setAttribute('data-testid', 'agent-response');
    const md = doc.createElement('div');
    md.setAttribute('data-markdown-root', 'true');
    md.textContent = pairs[i][1];
    agentResp.appendChild(md);
    respWrap.appendChild(agentResp);

    if (i === pairs.length - 1) {
      const actionRow = doc.createElement('div');
      actionRow.style.display = 'flex';
      const copyBtn = doc.createElement('button');
      copyBtn.setAttribute('aria-label', '复制');
      actionRow.appendChild(copyBtn);
      respWrap.appendChild(actionRow);
    }

    view.appendChild(userStep);
    view.appendChild(respWrap);
  }
  doc.body.appendChild(view);

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/c/conv-4-turns' },
    addEventListener() {},
    getComputedStyle: el => ({
      display: el.style?.display || 'block',
      flexDirection: 'row',
      visibility: 'visible',
      opacity: '1'
    }),
    Event: class Event { constructor(t) { this.type = t; } }
  };

  const clientCode = readFileSync(resolve('lib/client-ui.js'), 'utf8');
  const sandbox = {
    globalThis: {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    AbortController
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox);

  let captured = null;
  const controller = sandbox.__ptmodCreateFollowupCards({
    document: doc,
    window: win,
    getPathname: () => '/c/conv-4-turns',
    initialConfig: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' },
    async request(method, params) {
      if (method === 'followup.getConfig') {
        return { ok: true, config: { enabled: true, ready: true, hasApiKey: true, model: 'm1', triggerMode: 'on-reply-complete' } };
      }
      if (method === 'followup.generate') {
        captured = params;
        return {
          ok: true,
          suggestions: [
            { title: '继续生成汇总表', prompt: '继续生成各门店毛利率汇总表' },
            { title: '调整汇报格式', prompt: '按给老板看的格式排版一下' },
            { title: '核对异常行', prompt: '列出刚才跳过或修正的行' }
          ]
        };
      }
      return { ok: false };
    }
  });

  try {
    await controller.triggerGenerate({ force: false });
    assert.ok(captured, 'followup.generate should be called');
    assert.equal(captured.turns.length, 3, 'should keep recent 3-turn window');
    assert.equal(captured.totalTurns, 4, 'should report total visible turns');
    assert.equal(captured.firstUserGoal, '第一轮：请帮我生成给老板看的毛利率汇总表');
    assert.match(captured.turns[0].user, /第二轮/);
  } finally {
    controller.dispose();
  }
});
