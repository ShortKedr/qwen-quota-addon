'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { isQuotaRequest, parseQuota } = require('../quota-check.cjs');

const endpoint = 'https://sg-entitlement.qwen.com/api/entitlement/agent/usage';

test('accepts the billing GET with a query string and ignores preflight or lookalike URLs', () => {
  assert.equal(isQuotaRequest({ method: 'GET', url: endpoint + '?region=example' }), true);
  assert.equal(isQuotaRequest({ method: 'OPTIONS', url: endpoint }), false);
  assert.equal(isQuotaRequest({ method: 'GET', url: endpoint + '/history' }), false);
  assert.equal(isQuotaRequest({ method: 'GET', url: endpoint.replace('qwen.com', 'example.com') }), false);
  assert.equal(isQuotaRequest({ method: 'GET', url: 'invalid' }), false);
});

test('parses direct and wrapped quota payloads', () => {
  const resetAt = 1800000000000;
  const response = { success: true, httpCode: 200, data: { remainingPercent: 74.5, resetAt } };
  for (const payload of [response, { success: true, data: response }]) {
    const quota = parseQuota(payload, 200);
    assert.equal(quota.usedPercent, 25.5);
    assert.equal(quota.resetAt, resetAt);
    assert.ok(Number.isFinite(quota.checkedAt));
  }
});

test('distinguishes expired browser sign-in from unavailable or invalid quota', () => {
  assert.deepEqual(parseQuota(undefined, 401), { signInRequired: true });
  assert.deepEqual(parseQuota({ errorCode: 'NOT_LOGIN' }, 200), { signInRequired: true });
  assert.equal(parseQuota(undefined, 503), null);
  assert.equal(parseQuota({ success: true, data: { remainingPercent: 101 } }, 200), null);
});
