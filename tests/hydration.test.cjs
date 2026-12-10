const { test } = require('node:test');
const assert = require('node:assert/strict');
require('./register-typescript.cjs');
const { alertLevel, hydrationAlert, hydrationQuote } = require('../src/hydration.ts');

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

test('quote shows the actual reserve balance even when Borrow Cap is lower', async t => {
  const block = '0x1234';
  const aToken = 0x123n;
  const reserves = {
    '0000000a': { decimals: 6n, balance: 30_000_000000n },
    '00000016': { decimals: 6n, balance: 0n },
    '00000005': { decimals: 10n, balance: 12_3450000000n },
  };
  const encode = words => '0x' + words.map(word => word.toString(16).padStart(64, '0')).join('');

  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const { method, params } = JSON.parse(body);
    if (method === 'eth_getBlockByNumber') {
      return Response.json({ jsonrpc: '2.0', id: 1, result: { number: block, timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16) } });
    }

    const [{ to, data }, blockTag] = params;
    assert.equal(method, 'eth_call');
    assert.equal(blockTag, block);
    if (data.startsWith('0x35ea6a75')) {
      const { decimals } = reserves[data.slice(-8)];
      const reserve = Array(15).fill(0n);
      reserve[0] = (10_000n << 80n) | (decimals << 48n);
      reserve[8] = aToken;
      reserve[10] = 0x456n;
      return Response.json({ jsonrpc: '2.0', id: 1, result: encode(reserve) });
    }

    assert.equal(data, '0x70a08231' + encode([aToken]).slice(2));
    return Response.json({ jsonrpc: '2.0', id: 1, result: encode([reserves[to.slice(-8)].balance]) });
  });

  const quote = await hydrationQuote();
  assert.match(quote, /Reserve Balance\n30,000 USDT\n0 USDC\n12.345 DOT\nBlock: 4660\nTime: .* \(UTC\+8\)/);
  assert.equal(fetchMock.mock.callCount(), 7);
});

test('rejects an unrelated RPC response before interpreting its result', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ jsonrpc: '2.0', id: 2, result: {} }));
  await assert.rejects(hydrationQuote(), /Hydration RPC failed: eth_getBlockByNumber/);
});
