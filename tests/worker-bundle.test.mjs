import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const output = new URL('../.cloudflare/output/v1/workers/default/', import.meta.url);
const config = JSON.parse(readFileSync(new URL('worker.config.json', output), 'utf8'));
const { default: worker } = await import(new URL('bundle/' + config.manifest.mainModule, output));

const groupId = -1001234567890;
const secret = 'test-webhook-secret';
const header = 'X-Telegram-Bot-Api-Secret-Token';
const hnCron = '30 2 * * *';
const briefCron = '0 3 * * *';

function setup(t) {
  const records = new Map();
  const messages = [];
  const requests = [];
  const menu = new Map();
  const env = {
    TELEGRAM_BOT_TOKEN: 'test-token',
    TELEGRAM_CHAT_ID: String(groupId),
    TELEGRAM_WEBHOOK_SECRET: secret,
    COMMAND_SYNC_TOKEN: 'test-menu-token',
    BRIEF_BASE_URL: 'https://worker.example',
    HN_STORIES: {
      async get(key, type) {
        const value = records.get(key);
        return value === undefined ? null : type === 'json' ? JSON.parse(value) : value;
      },
      async put(key, value) { records.set(key, value); },
    },
  };

  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    requests.push(url);
    if (url.hostname === 'api.telegram.org') {
      const payload = JSON.parse(options.body);
      const key = JSON.stringify(payload.scope);
      switch (url.pathname) {
        case '/bottest-token/sendMessage':
          messages.push(payload);
          return Response.json({ ok: true });
        case '/bottest-token/getChatAdministrators':
          return Response.json({ ok: true, result: [{ status: 'creator', user: { id: 42 } }] });
        case '/bottest-token/setMyCommands':
          menu.set(key, payload.commands);
          return Response.json({ ok: true, result: true });
        case '/bottest-token/getMyCommands':
          return Response.json({ ok: true, result: menu.get(key) });
        default:
          assert.fail('Unexpected Telegram API method');
      }
    }
    if (url.hostname === 'hacker-news.firebaseio.com') {
      if (url.pathname === '/v0/topstories.json') return Response.json([123]);
      assert.equal(url.pathname, '/v0/item/123.json');
      return Response.json({
        id: 123, type: 'story', title: 'Bundled HN story', url: 'https://example.com/story',
        by: 'tester', time: 1700000000, score: 100, descendants: 1,
      });
    }
    if (url.hostname === 'rpc.hydradx.cloud') {
      const { method, params } = JSON.parse(options.body);
      const block = '0x1234';
      if (method === 'eth_getBlockByNumber') {
        const timestamp = '0x' + Math.floor(Date.now() / 1000).toString(16);
        return Response.json({ result: { number: block, timestamp } });
      }
      const [{ to, data }, blockTag] = params;
      assert.equal(method, 'eth_call');
      assert.equal(blockTag, block);
      const reserve = data.startsWith('0x35ea6a75');
      const asset = (reserve ? data : to).slice(-2);
      const decimals = { '0a': 6n, '16': 6n, '05': 10n }[asset];
      const words = reserve ? Array(15).fill(0n) : [123n * 10n ** decimals];
      if (reserve) {
        words[0] = decimals << 48n;
        words[8] = 1n;
      } else {
        assert.match(data, /^0x70a08231/);
      }
      return Response.json({ result: '0x' + words.map(word => word.toString(16).padStart(64, '0')).join('') });
    }
    // Exercise the brief's partial-source failure behavior without external I/O.
    return new Response('', { status: 503 });
  });

  const pending = [];
  const ctx = { waitUntil: promise => pending.push(promise) };
  async function fetchWorker(path, init) {
    const response = await worker.fetch(new Request(new URL(path, env.BRIEF_BASE_URL), init), env, ctx);
    await Promise.all(pending.splice(0));
    return response;
  }
  async function scheduled(cron) {
    await worker.scheduled({ cron }, env, ctx);
    await Promise.all(pending.splice(0));
  }
  return { env, records, messages, requests, menu, fetchWorker, scheduled };
}

function telegramUpdate(chatId = groupId, command = '/top10hn') {
  return JSON.stringify({
    update_id: 123,
    message: {
      chat: { id: chatId, type: 'supergroup' },
      text: command,
      entities: [{ type: 'bot_command', offset: 0, length: command.length }],
    },
  });
}

test('bundled Webhook authenticates requests and only replies to the configured group', async t => {
  const s = setup(t);
  for (const headers of [{}, { [header]: 'wrong-secret' }]) {
    const response = await s.fetchWorker('/webhook', { method: 'POST', headers, body: 'invalid JSON' });
    assert.equal(response.status, 403);
  }
  delete s.env.TELEGRAM_WEBHOOK_SECRET;
  const post = body => s.fetchWorker('/webhook', { method: 'POST', headers: { [header]: secret }, body });
  assert.equal((await post(telegramUpdate())).status, 403);
  s.env.TELEGRAM_WEBHOOK_SECRET = secret;
  assert.equal((await post(telegramUpdate(groupId - 1))).status, 200);
  assert.equal(s.requests.length, 0);
  assert.equal((await post(telegramUpdate())).status, 200);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].chat_id, String(groupId));
  assert.match(s.messages[0].text, /Bundled HN story/);
});

test('bundled command menu reads Vite raw import and exposes /hylid', async t => {
  const s = setup(t);
  const response = await s.fetchWorker('/admin/commands/sync', {
    method: 'POST', headers: { [header]: s.env.COMMAND_SYNC_TOKEN },
  });
  assert.equal(response.status, 200);
  const commands = s.menu.get(JSON.stringify({ type: 'default' }));
  assert.ok(commands.some(command => command.command === 'hylid'));
});

test('bundled /hylid still sends reserve balances on demand', async t => {
  const s = setup(t);
  const response = await s.fetchWorker('/webhook', {
    method: 'POST', headers: { [header]: secret }, body: telegramUpdate(groupId, '/hylid'),
  });
  assert.equal(response.status, 200);
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0].text, /Reserve Balance\n123 USDT\n123 USDC\n123 DOT/);
});

test('build output and scheduled handler support only the two daily jobs', async t => {
  const s = setup(t);
  delete s.env.TELEGRAM_WEBHOOK_SECRET;
  assert.deepEqual(config.triggers.map(({ schedule }) => schedule).sort(), [briefCron, hnCron]);
  await assert.rejects(s.scheduled('*/10 * * * *'), /Unsupported scheduled cron/);
  assert.equal(s.requests.length, 0);

  await s.scheduled(hnCron);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].chat_id, String(groupId));
  assert.match(s.messages[0].text, /Hacker News Daily Digest[\s\S]*Bundled HN story/);
  assert.ok(s.records.has('hn:top10'));
  assert.equal(s.records.has('brief:v2:latest'), false);

  await s.scheduled(briefCron);
  assert.equal(s.messages.length, 2);
  assert.equal(s.messages[1].chat_id, String(groupId));
  const reportId = s.records.get('brief:v2:latest');
  assert.ok(reportId);
  const reportUrl = s.messages[1].reply_markup.inline_keyboard[0][0].url;
  assert.equal(reportUrl, `https://worker.example/brief/${reportId}`);
  const report = await s.fetchWorker(reportUrl);
  assert.equal(report.status, 200);
  assert.match(report.headers.get('Content-Type'), /text\/html/);
  assert.ok(s.requests.every(url => url.hostname !== 'rpc.hydradx.cloud'));
});
