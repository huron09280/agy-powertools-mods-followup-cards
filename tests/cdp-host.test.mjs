import test from 'node:test';
import assert from 'node:assert/strict';
import { isAntigravityHubTarget, shouldHealProbe } from '../lib/cdp-host.mjs';

test('isAntigravityHubTarget accepts both http and https loopback Antigravity hub pages and rejects others', () => {
  const ws = 'ws://127.0.0.1:53082/devtools/page/ABC';

  assert.equal(isAntigravityHubTarget({
    type: 'page',
    url: 'http://127.0.0.1:61234/c/def800d8-b0c0-463d-ae7b-38e7ffc8c505',
    title: 'My Chat',
    webSocketDebuggerUrl: ws
  }), true);

  assert.equal(isAntigravityHubTarget({
    type: 'page',
    url: 'https://127.0.0.1:61234/c/def800d8-b0c0-463d-ae7b-38e7ffc8c505',
    title: 'My Chat',
    webSocketDebuggerUrl: ws
  }), true);

  assert.equal(isAntigravityHubTarget({
    type: 'page',
    url: 'http://localhost:61234/powertools',
    title: 'Powertools',
    webSocketDebuggerUrl: ws
  }), true);

  // Reject splash data URLs, remote hosts, and non-page targets
  assert.equal(isAntigravityHubTarget({
    type: 'page',
    url: 'data:text/html,<html></html>',
    title: 'Antigravity',
    webSocketDebuggerUrl: ws
  }), false);

  assert.equal(isAntigravityHubTarget({
    type: 'page',
    url: 'https://example.com/c/def800d8-b0c0-463d-ae7b-38e7ffc8c505',
    title: 'Antigravity',
    webSocketDebuggerUrl: ws
  }), false);

  assert.equal(isAntigravityHubTarget({
    type: 'iframe',
    url: 'http://127.0.0.1:61234/c/def800d8-b0c0-463d-ae7b-38e7ffc8c505',
    title: 'Antigravity',
    webSocketDebuggerUrl: ws
  }), false);
});

test('shouldHealProbe accurately classifies loading, missing binding, unhealthy client, version mismatch, and healthy states', () => {
  assert.deepEqual(shouldHealProbe(null, '1.0.8'), {
    heal: true,
    rebind: true,
    reason: 'invalid-probe'
  });

  assert.deepEqual(shouldHealProbe({ readyState: 'loading', hasBinding: false, alive: false, version: '' }, '1.0.8'), {
    heal: false,
    rebind: false,
    reason: 'loading'
  });

  assert.deepEqual(shouldHealProbe({ readyState: 'complete', hasBinding: false, alive: true, version: '1.0.8' }, '1.0.8'), {
    heal: true,
    rebind: true,
    reason: 'missing-binding'
  });

  assert.deepEqual(shouldHealProbe({ readyState: 'complete', hasBinding: true, alive: false, version: '1.0.8' }, '1.0.8'), {
    heal: true,
    rebind: false,
    reason: 'unhealthy-client'
  });

  assert.deepEqual(shouldHealProbe({ readyState: 'complete', hasBinding: true, alive: true, version: '1.0.7' }, '1.0.8'), {
    heal: true,
    rebind: false,
    reason: 'version-mismatch'
  });

  assert.deepEqual(shouldHealProbe({ readyState: 'complete', hasBinding: true, alive: true, version: '1.0.8' }, '1.0.8'), {
    heal: false,
    rebind: false,
    reason: 'healthy'
  });
});
