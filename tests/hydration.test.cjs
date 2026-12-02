const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./register-typescript.cjs');
const { alertLevel, hydrationAlert } = require('../src/hydration.ts');

test('USDT thresholds use base units and include the lower bound of WARNING', () => {
  assert.equal(alertLevel(99_999_999999n), 'CRITICAL');
  assert.equal(alertLevel(100_000_000000n), 'WARNING');
  assert.equal(alertLevel(149_999_999999n), 'WARNING');
  assert.equal(alertLevel(150_000_000000n), null);
});

test('a failed RPC produces an exception notification with UTC+8 time', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code: -32000 } }));
  assert.match(await hydrationAlert(), /Level: RPC ERROR\nAvailable Liquidity: unavailable\nTime: .* \(UTC\+8\)/);
});
