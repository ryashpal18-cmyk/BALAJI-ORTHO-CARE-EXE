'use strict';
const assert = require('assert/strict');
const { test } = require('node:test');
const { createSmsSender } = require('../sms-outbox.cjs');
const { validateTextBeeConfig } = require('../textbee-config.cjs');

test('Balaji sends to the selected gateway with a stable request identity', async () => {
  const apiKey = 'local-integration-test-key';
  const config = validateTextBeeConfig({
    provider: 'balaji', apiUrl: process.env.TEST_BALAJI_ORIGIN || 'https://balaji.example.test', apiKey,
  });
  assert.ok(config.apiUrl.endsWith('/api/messages'));
  assert.throws(() => validateTextBeeConfig({ provider: 'balaji', apiKey, apiUrl: 'http://balaji.example.test' }));
  assert.throws(() => validateTextBeeConfig({ provider: 'balaji', apiKey, apiUrl: 'https://x.invalid/wrong' }));
  const journal = new Map();
  const requests = [];
  const sender = createSmsSender({
    store: { metaGet: key => journal.get(key), metaSet: (key, value) => journal.set(key, value) },
    getConfig: () => config,
    fetchImpl: async (url, options) => {
      requests.push(options);
      assert.equal(url, config.apiUrl);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers['x-api-key'], apiKey);
      assert.match(options.headers['Idempotency-Key'], /^[a-f0-9]{64}$/);
      assert.deepEqual(JSON.parse(options.body), { number: '+919123456780', message: 'Synthetic bill SMS' });
      if (process.env.TEST_BALAJI_ORIGIN) return fetch(url, options);
      return { ok: requests.length === 2, status: 429 };
    },
  });
  const sms = { requestId: 'synthetic-bill-1', mobile: '9123456780', message: 'Synthetic bill SMS' };
  if (!process.env.TEST_BALAJI_ORIGIN) {
    assert.equal((await sender(sms)).ok, false);
  }
  assert.equal((await sender(sms)).ok, true);
  assert.equal((await sender(sms)).ok, true);
  assert.equal(requests.length, process.env.TEST_BALAJI_ORIGIN ? 1 : 2);
  if (requests.length === 2) assert.equal(requests[0].headers['Idempotency-Key'], requests[1].headers['Idempotency-Key']);
});

test('existing TextBee configuration stays compatible', () => {
  const existing = { apiUrl: 'https://api.textbee.dev/api/v1/gateway/send-sms', apiKey: 'old-key', deviceId: 'old-device' };
  assert.deepEqual(validateTextBeeConfig(existing), existing);
});
