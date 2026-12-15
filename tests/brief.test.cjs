const assert = require('node:assert/strict');
const { test, afterEach, mock } = require('node:test');
require('./register-typescript.cjs');
const { getBrief, readBrief, renderBrief, BRIEF_TTL, BRIEF_RETENTION_TTL, BRIEF_LATEST_KEY, BRIEF_REPORT_PREFIX } = require('../src/brief.ts');
const { fetchExchangeRates } = require('../src/exrate-api.ts');
const worker = require('../src/index.ts').default;

afterEach(() => mock.restoreAll());

function setup(trendResponse) {
  const records = new Map();
  const writes = [];
  const requests = [];
  const messages = [];
  let revision = 1;
  const kv = {
    get: async (key, type) => {
      if (!records.has(key)) return null;
      return type === 'json' ? JSON.parse(records.get(key)) : records.get(key);
    },
    put: async (key, value, options) => { records.set(key, value); writes.push({ key, options }); },
  };
  const env = {
    HN_STORIES: kv, TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_CHAT_ID: '-1001234567890',
    TELEGRAM_WEBHOOK_SECRET: 'test-secret', CURRENCY_API_KEY: 'test-currency-key',
    BRIEF_BASE_URL: 'https://worker.example',
  };
  mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    if (u.hostname === 'api.telegram.org') {
      messages.push(JSON.parse(options.body));
      return Response.json({ ok: true });
    }
    requests.push(url);
    if (u.pathname.endsWith('/coins/markets')) return trendResponse ? trendResponse(options) : Response.json(
      u.searchParams.get('ids').split(',').map(id => ({ id, sparkline_in_7d: { price: [100,101,102] } })));
    if (u.hostname === 'api.coingecko.com') return Response.json(Object.fromEntries(
      ['bitcoin', 'ethereum', 'binancecoin', 'solana', 'the-open-network', 'polkadot', 'chainlink', 'avalanche-2', 'uniswap', 'aave', 'pax-gold']
        .map(id => [id, { usd: 100 + revision, usd_24h_change: revision, last_updated_at: Math.floor(Date.now() / 1000) }])));
    if (u.hostname === 'api.exchange.coinbase.com') return Response.json({ open: '100', last: String(100 + revision) });
    if (u.hostname === 'query1.finance.yahoo.com') return Response.json({ chart: { error: null, result: [{ indicators: { quote: [{ close: [100,101,102] }] }, meta: {
      symbol: decodeURIComponent(u.pathname.split('/').pop()), currency: 'USD', regularMarketPrice: 100 + revision,
      chartPreviousClose: 100, regularMarketTime: Math.floor(Date.now() / 1000),
    } }] } });
    if (u.hostname === 'api.currencyapi.com') return Response.json({
      meta: { last_updated_at: new Date().toISOString() },
      data: Object.fromEntries(['PHP', 'CNY', 'MYR', 'TWD', 'HKD', 'THB', 'VND'].map(c => [c, { value: revision }])),
    });
    // Failure of a calendar or fuel source must not prevent the rest of the brief.
    return new Response('', { status: 503 });
  });
  return { env, records, writes, requests, messages, next: () => revision++ };
}

function healthySources() {
  mock.method(require('../src/calendar.ts'), 'fetchCalendar', async () => ({
    events: [], sources: ['BLS', 'Fed', 'EIA'].map(source => ({ source, ok: true })),
  }));
  mock.method(require('../src/oil.ts'), 'fetchOilPrices', async () => ({
    international: ['BZ=F', 'CL=F'].map(symbol => ({ symbol, price: 100 })),
    philippines: { publishedAt: '2026-12-14', diesel: 50, gasoline: 60 },
  }));
}

test('manual generation caches one immutable report for 24 hours and subsequent requests do not fetch', async () => {
  healthySources();
  const s = setup();
  const first = await getBrief(s.env);
  const calls = s.requests.length;
  s.next();
  const cached = await getBrief(s.env);
  assert.equal(cached.id, first.id);
  assert.equal(cached.generatedAt, first.generatedAt);
  assert.equal(cached.html, first.html);
  assert.equal(s.requests.length, calls);
  assert.ok(calls >= 18);
  assert.match(s.requests[0], /coins\/markets/);
  assert.match(s.requests[1], /simple\/price/);
  assert.ok(s.writes.filter(w => w.key.startsWith(BRIEF_REPORT_PREFIX)).every(w => w.options.expirationTtl === 7 * 86400));
  assert.ok(s.writes.filter(w => w.key === BRIEF_LATEST_KEY).every(w => w.options.expirationTtl === 86400));
  assert.equal(s.records.get(BRIEF_LATEST_KEY), first.id);
  assert.equal(first.quality, 'complete');
  assert.equal((first.html.match(/<a class="card /g) || []).length, 26);
  const market = first.html.match(/<section id="market">([\s\S]*?)<\/section>/)[1];
  assert.equal((market.match(/<svg /g) || []).length, 5);
  assert.match(market, /%5ETNX\/"/);
  assert.match(market, /101\.000%<\/b><em>\+100\.0 bp/);
  assert.match(first.html, /id="fill-BTC"/);
  assert.match(first.html, /id="fill-AAPL"/);
});

test('24 hours refreshes the latest cache while historical links remain readable for 7 days', async () => {
  healthySources();
  const s = setup();
  let now = Date.now();
  mock.method(Date, 'now', () => now);
  const first = await getBrief(s.env);
  const calls = s.requests.length;
  now += BRIEF_TTL * 1000;
  assert.equal((await readBrief(s.env.HN_STORIES, first.id)).html, first.html);
  s.next();
  const fresh = await getBrief(s.env);
  assert.notEqual(fresh.id, first.id);
  assert.ok(s.requests.length > calls);
  assert.equal(fresh.generatedAt, now);
  const callsAfterRefresh = s.requests.length;
  const page = await worker.fetch(new Request(`https://worker.example/brief/${first.id}`), s.env, {});
  assert.equal(page.status, 200);
  assert.equal(await page.text(), first.html);
  assert.equal(s.requests.length, callsAfterRefresh);
  assert.equal(s.messages.length, 0);
  now = first.generatedAt + BRIEF_RETENTION_TTL * 1000 - 1;
  assert.ok(await readBrief(s.env.HN_STORIES, first.id));
  now++;
  assert.equal(await readBrief(s.env.HN_STORIES, first.id), null);
  assert.equal((await worker.fetch(new Request(`https://worker.example/brief/${first.id}`), s.env, {})).status, 410);
});

test('watchlist update ignores the old latest pointer and preserves its historical report', async () => {
  const s = setup();
  const old = await getBrief(s.env);
  s.records.set('brief:v1:latest', old.id);
  s.records.delete(BRIEF_LATEST_KEY);
  s.next();
  const fresh = await getBrief(s.env);
  assert.notEqual(fresh.id, old.id);
  assert.equal((await readBrief(s.env.HN_STORIES, old.id)).html, old.html);
  assert.match(fresh.html, /PAXG/);
  assert.match(fresh.html, />ANT</);
  assert.doesNotMatch(fresh.html, />GLD<|股票与黄金/);
  assert.doesNotMatch(fresh.summary, /部分数据缺失：[^\n]*Crypto/);
  assert.doesNotMatch(fresh.summary, /股票与黄金/);
});

test('scheduled execution forces fresh data, bypasses currency cache and updates manual cache', async () => {
  const s = setup();
  const old = await getBrief(s.env);
  const oldCalls = s.requests.length;
  assert.ok(s.records.has('exrate:latest'));
  s.next();
  const pending = [];
  await worker.scheduled({ cron: '0 3 * * *' }, s.env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  assert.ok(s.requests.length > oldCalls);
  assert.equal(s.requests.filter(url => new URL(url).hostname === 'api.currencyapi.com').length, 2);
  const fresh = await getBrief(s.env);
  assert.notEqual(fresh.id, old.id);
  assert.match(fresh.summary, /BTC：\$102\.00/);
  assert.equal((await readBrief(s.env.HN_STORIES, old.id)).html, old.html);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].chat_id, s.env.TELEGRAM_CHAT_ID);
  assert.equal(s.messages[0].reply_markup.inline_keyboard[0][0].url, `https://worker.example/brief/${fresh.id}`);
});

test('a scheduled snapshot write times out after its 10-second budget and sends one failure notice', async () => {
  const s = setup();
  const put = s.env.HN_STORIES.put;
  let snapshotStarted = false;
  mock.method(s.env.HN_STORIES, 'put', (key, value, options) => {
    if (!key.startsWith(BRIEF_REPORT_PREFIX)) return put(key, value, options);
    snapshotStarted = true;
    return new Promise(() => {});
  });
  const schedule = globalThis.setTimeout;
  const deadlines = [];
  mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === 10000) deadlines.push(ms);
    return schedule(callback, ms === 10000 ? 1 : ms, ...args);
  });
  const pending = [];
  await worker.scheduled({ cron: '0 3 * * *' }, s.env, { waitUntil: promise => pending.push(promise) });
  await assert.rejects(Promise.all(pending), { name: 'BriefSnapshotTimeoutError' });
  assert.equal(snapshotStarted, true);
  assert.deepEqual(deadlines, [10000]);
  assert.equal(s.records.has(BRIEF_LATEST_KEY), false);
  assert.equal(JSON.parse(s.records.get('status:v1:telegram')).ok, false);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].chat_id, s.env.TELEGRAM_CHAT_ID);
  assert.match(s.messages[0].text, /财经日报发送失败[\s\S]*KV 超时（10 秒）/);
  assert.equal(s.messages[0].reply_markup, undefined);
});

test('10:30 HN cron sends news to the configured group without generating a market brief', async () => {
  const s = setup();
  delete s.env.TELEGRAM_WEBHOOK_SECRET;
  const stories = mock.method(require('../src/hn-api.ts'), 'getStoriesByRange', async (start, end) => {
    assert.equal(start, 1);
    assert.equal(end, 10);
    return [{ id: 123, title: 'Scheduled HN story', url: 'https://example.com/story',
      score: 100, by: 'author', time: 1700000000, descendants: 12 }];
  });
  const pending = [];
  await worker.scheduled({ cron: '30 2 * * *' }, s.env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  assert.equal(stories.mock.callCount(), 1);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].chat_id, s.env.TELEGRAM_CHAT_ID);
  assert.match(s.messages[0].text, /Hacker News Daily Digest/);
  assert.match(s.messages[0].text, /Scheduled HN story/);
  assert.equal(s.requests.length, 0);
  assert.equal(s.records.has(BRIEF_LATEST_KEY), false);
});

test('unsupported cron fails without sending a message', async () => {
  const s = setup();
  await assert.rejects(worker.scheduled({ cron: '0 4 * * *' }, s.env, {
    waitUntil: () => assert.fail('Unexpected scheduled work'),
  }), /Unsupported scheduled cron/);
  assert.equal(s.messages.length, 0);
});

test('group /brief uses the same cached report and the button opens HTML without fetching sources', async () => {
  const s = setup();
  const report = await getBrief(s.env);
  const calls = s.requests.length;
  const pending = [];
  await worker.fetch(new Request('https://worker.example/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'test-secret' },
    body: JSON.stringify({ update_id: 1, message: {
      chat: { id: -1001234567890, type: 'supergroup' }, text: '/brief',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    } }),
  }), s.env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  const button = s.messages[0].reply_markup.inline_keyboard[0][0];
  assert.equal(button.text, '查看完整简报');
  const page = await worker.fetch(new Request(button.url), s.env, {});
  assert.equal(page.status, 200);
  assert.equal(await page.text(), report.html);
  assert.match(page.headers.get('Content-Type'), /text\/html/);
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  assert.equal(s.requests.length, calls);
  assert.equal((await worker.fetch(new Request(button.url, { method: 'HEAD' }), s.env, {})).status, 200);
  assert.equal((await worker.fetch(new Request(button.url, { method: 'POST' }), s.env, {})).status, 405);
});

test('missing and malformed report links return an expiry page without generating or sending anything', async () => {
  const s = setup();
  for (const path of ['/brief/latest', '/brief/00000000-0000-4000-8000-000000000000']) {
    const response = await worker.fetch(new Request('https://worker.example' + path), s.env, {});
    assert.equal(response.status, 410);
    assert.match(await response.text(), /发送 \/brief/);
  }
  assert.equal(s.requests.length, 0);
  assert.equal(s.messages.length, 0);
});

test('fresh currency requests never fall back to older cached rates', async () => {
  const s = setup();
  await getBrief(s.env);
  mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
  await assert.rejects(fetchExchangeRates('key', s.env.HN_STORIES, { forceRefresh: true }));
});

test('rendering preserves approved order, flags and dates, and escapes upstream text', () => {
  const html = renderBrief({ market: null, crypto: [{ symbol: '<script>bad</script>', price: null, change24h: null }],
    stocks: null, oil: null, exrate: { PHP: 1, CNY: 2, MYR: 3, TWD: 4, HKD: 5, THB: 6, VND: 7, updatedAt: '2026-11-13 23:30 UTC' },
    calendar: { days: 7, fetchedAt: Date.now(), sources: [{ source: 'BLS', ok: true }], events: [
      { title: '<img src=x onerror=bad()>', time: Date.now(), source: 'BLS' },
    ] },
  }, Date.parse('2026-11-14T03:00:00Z'));
  const order = [...html.matchAll(/<section id="([^"]+)">/g)].map(m => m[1]);
  assert.deepEqual(order, ['market', 'crypto', 'stocks', 'exrate', 'oil', 'calendar']);
  assert.match(html, /2026\.11\.14 · 11:00 UTC\+8/);
  assert.equal((html.match(/UTC\+8/g) || []).length, 1);
  assert.match(html, /源更新时间：2026-11-14 07:30/);
  assert.match(html, /🇹🇼 TWD/);
  assert.doesNotMatch(html, /新台币|示例日期|排版预览|<script>bad|<img src=x/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
});

test('overlapping manual cache misses in one isolate share generation', async () => {
  const s = setup();
  const reports = await Promise.all([getBrief(s.env), getBrief(s.env), getBrief(s.env)]);
  assert.equal(new Set(reports.map(r => r.id)).size, 1);
  assert.equal(s.requests.filter(url => new URL(url).hostname === 'api.currencyapi.com').length, 1);
});

test('all image assets are embedded and the only script is served by the same Worker', async () => {
  const s = setup();
  const report = await getBrief(s.env);
  const images = [...report.html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(match => match[1]);
  assert.equal(images.length, 21);
  assert.ok(images.every(src => src.startsWith('data:image/')));
  assert.doesNotMatch(report.html, /<link[^>]+href="https?:|url\(https?:/);
  assert.match(report.html, /<script src="\/brief-nav\.js" defer>/);
  const script = await worker.fetch(new Request('https://worker.example/brief-nav.js'), s.env, {});
  assert.equal(script.status, 200);
  assert.match(await script.text(), /aria-current/);
});

test('production and example preserve all daily schedules and the brief is a public bot command', async () => {
  const { readFileSync } = require('node:fs');
  for (const path of ['../cloudflare.config.ts', '../cloudflare.config.example.ts']) {
    const { default: config } = await import(path);
    const crons = config.worker.triggers
      .map(({ schedule }) => schedule)
      .filter(schedule => schedule !== '*/10 * * * *');
    assert.deepEqual(crons.sort(), ['0 15-17 * * *', '0 3 * * *', '30 2 * * *']);
  }
  assert.match(readFileSync('commands.txt', 'utf8'), /^brief - /m);
});

test('brief retries one timeout, caches a complete batch and labels fallback without renewing it', async () => {
  healthySources();
  let calls = 0;
  let now = Date.now();
  mock.method(Date, 'now', () => now);
  const s = setup(() => {
    calls++;
    if (calls === 2) return Response.json(require('../src/crypto.ts').CRYPTO_SYMBOLS.map(({ id }) =>
      ({ id, sparkline_in_7d: { price: [1, 2] } })));
    if (calls === 3) return Response.json([{ id: 'bitcoin', sparkline_in_7d: { price: [3, 4] } }]);
    throw new DOMException('timeout', 'TimeoutError');
  });
  const first = await getBrief(s.env, true);
  assert.equal(calls, 2);
  assert.doesNotMatch(first.summary, /Crypto 走势/);
  const key = 'brief:crypto-trends:v1';
  const saved = s.records.get(key);
  assert.equal(s.writes.find(w => w.key === key).options.expirationTtl, 172800);
  now += 86400000;
  const fallback = await getBrief(s.env, true);
  assert.equal(calls, 4);
  assert.equal(fallback.quality, 'degraded');
  assert.equal(s.writes.at(-1).options.expirationTtl, 300);
  assert.match(fallback.summary, /Crypto 走势使用 .* UTC\+8 的缓存（ETH、/);
  assert.match(fallback.html, /Crypto 走势使用/);
  assert.equal(fallback.diagnostics.issues[0].seriesIssues.ETH, 'missing_row');
  assert.match(fallback.html, /未收到 response headers/);
  assert.equal(fallback.html.match(/<section id="crypto">([\s\S]*?)<\/section>/)[1].match(/<svg /g).length, 11);
  assert.equal(s.records.get(key), saved);
  now += 86400000;
  const expired = await getBrief(s.env, true);
  assert.equal(calls, 6);
  assert.match(expired.summary, /部分数据缺失：.*Crypto 走势/);
  assert.doesNotMatch(expired.summary, /走势使用/);
  assert.match(expired.html, /cache_expired/);
  assert.doesNotMatch(expired.html, /id="fill-BTC"/);
});

test('brief respects Retry-After and ignores malformed cache series', async () => {
  const s = setup(() => new Response('', { status: 429, headers: { 'Retry-After': '60' } }));
  s.records.set('brief:crypto-trends:v1', JSON.stringify({ savedAt: Date.now(), series: { bitcoin: [1, -2] } }));
  const report = await getBrief(s.env, true);
  assert.equal(s.requests.filter(url => url.includes('/coins/markets')).length, 1);
  assert.match(report.summary, /部分数据缺失：.*Crypto 走势/);
  assert.doesNotMatch(report.html, /id="fill-BTC"/);
});

test('one missing trend degrades the latest pointer for 5 minutes, then recovers on demand', async () => {
  healthySources();
  let now = Date.now();
  mock.method(Date, 'now', () => now);
  const timeouts = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, 'timeout', ms => {
    const signal = timeout(ms);
    timeouts.push([signal, ms]);
    return signal;
  });
  let attempts = 0;
  const s = setup(options => {
    assert.equal(timeouts.find(([signal]) => signal === options.signal)[1], 5000);
    attempts++;
    const coins = require('../src/crypto.ts').CRYPTO_SYMBOLS;
    return Response.json(coins.slice(attempts <= 2 ? 1 : 0).map(({ id }) =>
      ({ id, sparkline_in_7d: { price: [2, 3] } })));
  });
  const partial = await getBrief(s.env);
  assert.equal(attempts, 2);
  assert.equal(partial.quality, 'degraded');
  assert.match(partial.summary, /部分数据缺失：Crypto 走势（BTC）/);
  assert.match(partial.html, /部分数据缺失：Crypto 走势（BTC）/);
  assert.equal(s.writes.at(-1).key, BRIEF_LATEST_KEY);
  assert.equal(s.writes.at(-1).options.expirationTtl, 300);
  now += 299999;
  assert.equal((await getBrief(s.env)).id, partial.id);
  now++;
  const fresh = await getBrief(s.env);
  assert.equal(attempts, 3);
  assert.equal(fresh.quality, 'complete');
  assert.equal(s.writes.at(-1).options.expirationTtl, 86400);
  assert.equal((await readBrief(s.env.HN_STORIES, partial.id)).html, partial.html);
  assert.equal(s.messages.length, 0);
});

test('other missing sections also shorten the latest cache', async () => {
  const s = setup();
  const report = await getBrief(s.env);
  assert.equal(report.quality, 'degraded');
  assert.match(report.summary, /油价、经济日程/);
  assert.equal(s.writes.at(-1).options.expirationTtl, 300);
});

test('brief starts five separate HTTP batches and waits for the slowest request in each', async () => {
  const s = setup();
  const original = globalThis.fetch;
  const batches = [];
  let active = 0;
  mock.method(globalThis, 'fetch', async (url, options) => {
    if (!active) batches.push([]);
    const batch = batches.at(-1);
    batch.push(decodeURIComponent(new URL(url).pathname.split('/').pop()));
    active++;
    try {
      // Leave one request outstanding after the others have finished.
      if (batch.length === 1) await new Promise(resolve => setImmediate(resolve));
      return await original(url, options);
    } finally { active--; }
  });
  await getBrief(s.env);
  assert.deepEqual(batches.map(batch => batch.length), [3, 5, 5, 5, 6]);
  assert.deepEqual(batches[0].slice(0, 2), ['markets', 'price']);
  assert.deepEqual(batches[1], ['^GSPC', '^IXIC', 'DX-Y.NYB', '^TNX', '^VIX']);
  assert.deepEqual([...batches[2], ...batches[3]], require('../src/stocks.ts').STOCK_SYMBOLS);
});

test('slow early batches do not skip later sources or publish before the final response', async () => {
  const s = setup();
  let now = Date.now();
  mock.method(Date, 'now', () => now);
  let publishedEarly;
  const original = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (url, options) => {
    const response = await original(url, options);
    if (url.includes('simple/price')) now += 20000;
    if (url.includes('www.bls.gov')) {
      await new Promise(resolve => setImmediate(resolve));
      publishedEarly = s.writes.some(w => w.key.startsWith(BRIEF_REPORT_PREFIX) || w.key === BRIEF_LATEST_KEY);
    }
    return response;
  });
  const report = await getBrief(s.env);
  assert.equal(publishedEarly, false);
  assert.equal(s.requests.length, 24);
  assert.equal(report.quality, 'degraded');
  assert.match(report.html, /部分数据缺失：油价、经济日程/);
  assert.match(report.summary, /部分数据缺失：油价、经济日程/);
  assert.equal(report.generatedAt, now);
  assert.ok(s.requests.some(url => url.includes('www.bls.gov')));
});

test('diagnostics survive KV reload and link Telegram, HTML and structured logs without exposing secrets', async () => {
  const warn = mock.method(console, 'warn', () => {});
  let calls = 0;
  const s = setup(() => {
    if (++calls === 1) throw new DOMException('private-payload', 'TimeoutError');
    return new Response('private-payload', { status: 429, headers: { 'Retry-After': '60' } });
  });
  s.env.COINGECKO_API_KEY = 'private-key';
  const original = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('currencyapi.com')) return new Response('private-payload', { status: 401 });
    if (url.includes('/AAPL')) return new Response('private-payload');
    if (url.includes('/TSLA')) throw new TypeError('private-payload');
    if (url.includes('www.bls.gov')) return new Response('private-payload', { status: 403 });
    return original(url, options);
  });
  const pending = [];
  await worker.scheduled({ cron: '0 3 * * *' }, s.env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  const report = await readBrief(s.env.HN_STORIES, s.records.get(BRIEF_LATEST_KEY));
  const { traceId, issues } = report.diagnostics;
  assert.match(traceId, /^[a-f0-9]{12}$/);
  assert.ok(s.messages[0].text.includes(traceId));
  assert.ok(report.html.includes(traceId));
  assert.match(report.html, /<details class="diagnostics">/);
  const entries = warn.mock.calls.map(c => c.arguments[0]);
  const degraded = entries.find(e => e.event === 'brief_degraded');
  assert.equal(degraded.traceId, traceId);
  assert.deepEqual(degraded.issues, issues);
  assert.equal(entries.filter(e => e.event === 'crypto_trends_incomplete' && e.traceId === traceId).length, 2);
  const attempts = issues.filter(i => i.source === 'CoinGecko 7d');
  assert.deepEqual(attempts.map(i => [i.attempt, i.reason, i.httpStatus]), [[1, 'timeout', null], [2, 'http_error', 429]]);
  assert.equal(attempts[0].timeoutMs, 5000);
  assert.equal(attempts[1].retryAfter, '60');
  assert.equal(attempts[1].missingSymbols.length, 11);
  for (const [source, reason] of [
    ['Currency API', 'HTTP 401'], ['Yahoo AAPL', 'invalid_json'], ['Yahoo TSLA', '请求失败'],
    ['BLS', 'HTTP 403'], ['GasWatch PH', 'HTTP 503'], ['Crypto 走势 KV', 'cache_miss'],
  ]) assert.ok(issues.some(i => i.source === source && i.reason.includes(reason)), source);
  assert.doesNotMatch(JSON.stringify([entries, report]), /private-payload|private-key|test-currency-key/);
  assert.ok(!JSON.stringify(entries).includes(report.id));
});

test('failed Crypto quotes preserve primary and fallback reasons for the affected symbol', async () => {
  healthySources();
  const s = setup();
  const original = globalThis.fetch;
  mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('/simple/price')) {
      const data = await (await original(url, options)).json();
      data.bitcoin.last_updated_at -= 600;
      return Response.json(data);
    }
    if (url.includes('/BTC-USD/stats')) return new Response('', { status: 503 });
    return original(url, options);
  });
  const report = await getBrief(s.env);
  assert.equal(report.quality, 'degraded');
  assert.match(report.html, /Crypto BTC.*CoinGecko stale_quote → CoinGecko stale_quote → Coinbase HTTP 503/);
});
