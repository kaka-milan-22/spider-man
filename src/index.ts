import { hydrationAlert, hydrationQuote } from './hydration';
import { readCache, writeCache, withTimeout } from './storage';
import { Env, ProcessedStory, HNStory, TelegramUpdate } from './types';
import { getConfig } from './config';
import { getStoriesByRange } from './hn-api';
import { fetchCryptoPrices } from './crypto';
import { quotePage, saveQuotePage } from './crypto-page';
import { fetchCryptoTrends, formatCryptoPrices, type CardQuote } from './crypto-card';
import { quotePhoto } from './crypto-photo';
import { fetchStockPrices, formatStockPrices } from './stocks';
import { fetchOilPrices, formatOilPrices } from './oil';
import { fetchMarketOverview, formatMarketOverview } from './market';
import { fetchCalendar, formatCalendar } from './calendar';
import { observe, quoteAvailability, formatStatus } from './monitoring';
import { escapeHtml } from './display';
import {
  sendDigest,
  sendStoriesRange,
  parseCommand,
  isFlushCacheCommand,
  isCryptoCommand,
  isExRateCommand,
  isEthCommand,
  sendMessage,
  sendQuotePhoto,
  getGroupOwnerId,
  getWebhookStatus,
} from './telegram';
import { hasValidWebhookSecret, isAllowedGroup } from './access';
import { getArsTopStories } from './ars-api';
import { formatArsArticles } from './formatters';
import { fetchExchangeRates, formatExchangeRates } from './exrate-api';
import { fetchAndFormatEthBrief } from './eth-brief';
import { BriefSnapshotTimeoutError, sendBrief, serveBrief } from './brief';
import { syncCommandMenus, migrateWebhook } from './command-menu';
import { probeCryptoSources } from './crypto-probe';
import { lookupCoin, formatCoin } from './coin';

async function flushCache(kv: KVNamespace): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;

  const deadline = Date.now() + 10000;
  do {
    if (Date.now() >= deadline) throw new Error('清理缓存超时，可能已有部分记录删除，请稍后重试');
    const list = await withTimeout(() => kv.list({ cursor }));
    for (let start = 0; start < list.keys.length; start += 20) {
      if (Date.now() >= deadline) throw new Error('缓存清理超时');
      await Promise.all(list.keys.slice(start, start + 20).map(key => withTimeout(() => kv.delete(key.name))));
    }
    deleted += list.keys.length;
    cursor = list.list_complete ? undefined : list.cursor;
  } while (cursor);

  return deleted;
}

function processStory(story: HNStory): ProcessedStory | null {
  if (!story.url) {
    console.warn(`Story ${story.id} has no URL, skipping`);
    return null;
  }

  return {
    id: story.id,
    title: story.title,
    url: story.url,
    score: story.score,
    author: story.by,
    time: story.time,
    commentCount: story.descendants || 0,
  };
}

const HN_CACHE_KEY = 'hn:top10';
const HN_CACHE_TTL = 7200; // 120 minutes

async function fetchTopHNStories(kv: KVNamespace): Promise<ProcessedStory[]> {
  try {
    const cached = await readCache(() => kv.get(HN_CACHE_KEY, 'json'));
    if (cached) {
      console.log('Cache hit for HN top stories');
      return cached as ProcessedStory[];
    }

    const stories = await getStoriesByRange(1, 10);
    const processed = stories.map(processStory).filter((s): s is ProcessedStory => s !== null);

    if (processed.length > 0) {
      await writeCache(() => kv.put(HN_CACHE_KEY, JSON.stringify(processed), { expirationTtl: HN_CACHE_TTL }));
      console.log(`Cached ${processed.length} HN stories`);
    }

    return processed;
  } catch (error) {
    console.error('Error fetching HN stories:', error);
    try {
      const cached = await readCache(() => kv.get(HN_CACHE_KEY, 'json'));
      if (cached) {
        console.log('Returning cached data after fetch error');
        return cached as ProcessedStory[];
      }
    } catch (cacheError) {
      console.warn('Failed to read fallback cache:', cacheError);
    }
    return [];
  }
}

async function handleScheduled(env: Env): Promise<void> {
  console.log('Starting fresh market brief scheduled job');
  try {
    await observe(env.HN_STORIES, 'telegram', () => sendBrief(env, true));
  } catch (error) {
    if (error instanceof BriefSnapshotTimeoutError) {
      const config = getConfig(env);
      try {
        await sendMessage(config.telegramBotToken, config.telegramChatId,
          '⚠️ <b>财经日报发送失败</b>\n' + error.message);
      } catch {
        console.error('Failed to send the market brief timeout notice to Telegram');
      }
    }
    throw error;
  }
  console.log('Fresh market brief sent successfully');
}

async function handleHNDigest(env: Env): Promise<void> {
  console.log('Starting HN Telegram Bot scheduled job');
  const config = getConfig(env);
  const stories = await observe(env.HN_STORIES, 'hn', () => fetchTopHNStories(env.HN_STORIES),
    value => ({ ok: value.length > 0, detail: `${value.length} 条结果（可能来自缓存）` }));
  await observe(env.HN_STORIES, 'telegram', () =>
    sendDigest(config.telegramBotToken, config.telegramChatId, stories, new Date()));
  console.log('HN digest sent successfully');
}

async function handleCommand(
  env: Env,
  command: string,
  chatId: number,
  chatType: string,
  userId?: number,
  args = '',
  requestOrigin?: string
): Promise<void> {
  const config = getConfig(env);
  if (!isAllowedGroup(chatId, chatType, config.telegramChatId)) return;
  const reply = (text: string, options: { disableLinkPreview?: boolean } = {}) =>
    observe(env.HN_STORIES, 'telegram', () => sendMessage(config.telegramBotToken, String(chatId), text, options));

  const sendCards = async (prices: CardQuote[], trends: Map<string, number[]>, fallback: () => string) => {
    const [page, photo] = await Promise.all([
      saveQuotePage(env, requestOrigin, prices, trends),
      quotePhoto(prices, trends).catch(() => null),
    ]);
    if (photo) {
      await observe(env.HN_STORIES, 'telegram', () =>
        sendQuotePhoto(config.telegramBotToken, String(chatId), photo, page));
    } else {
      await reply(page || fallback(), { disableLinkPreview: true });
    }
  };

  try {
    if (command === '/hylid') {
      await reply(await hydrationQuote());
      return;
    }

    if (command === '/brief') {
      await observe(env.HN_STORIES, 'telegram', () => sendBrief(env, false, requestOrigin));
      return;
    }

    if (isFlushCacheCommand(command) || command === '/status') {
      // Silently ignore unauthorized attempts; do not advertise this hidden command.
      if (userId === undefined) return;
      let ownerId: number;
      try {
        ownerId = await getGroupOwnerId(config.telegramBotToken, config.telegramChatId);
      } catch {
        console.warn('Group owner verification failed; cache was not touched');
        return;
      }
      if (userId !== ownerId) return;
      if (command === '/status') {
        const webhook = await getWebhookStatus(config.telegramBotToken).catch(() => null);
        await reply(await formatStatus(env.HN_STORIES, webhook), { disableLinkPreview: true });
        return;
      }
      console.log(`Processing flush cache command for chat ${chatId}`);
      let deleted: number;
      try { deleted = await flushCache(env.HN_STORIES); }
      catch {
        await sendMessage(config.telegramBotToken, String(chatId), '❌ 缓存清理失败或超时，可能已有部分记录删除，请稍后重试');
        return;
      }
      // Do not recreate a status key immediately after clearing every cache key.
      await sendMessage(config.telegramBotToken, String(chatId), `✅ 已清除 ${deleted} 条缓存记录`);
      console.log(`Flushed ${deleted} cache entries`);
      return;
    }

    if (command === '/coin') {
      const result = await observe(env.HN_STORIES, 'coin',
        () => lookupCoin(args, { coinGeckoApiKey: env.COINGECKO_API_KEY }),
        value => ({ ok: value.status === 'not-found' || (value.status === 'found' && value.quote.price !== null),
          detail: value.status === 'not-found' ? '未匹配到币种'
            : value.status === 'unavailable' ? '行情服务暂时不可用'
            : value.quote.price === null ? '暂无报价' : '1/1 项可用' }));
      await reply(formatCoin(result));
      return;
    }

    if (isCryptoCommand(command)) {
      console.log(`Processing crypto command for chat ${chatId}`);
      const [prices, trends] = await Promise.all([
        observe(env.HN_STORIES, 'crypto', () => fetchCryptoPrices({ coinGeckoApiKey: env.COINGECKO_API_KEY }), quoteAvailability),
        fetchCryptoTrends(env.COINGECKO_API_KEY),
      ]);
      await sendCards(prices, trends, () => formatCryptoPrices(prices));
      console.log(`Sent ${prices.length} crypto prices`);
      return;
    }

    if (command === '/stocks' || command === '/market') {
      const market = command === '/market';
      const fetchPrices = market ? fetchMarketOverview : fetchStockPrices;
      const format = market ? formatMarketOverview : formatStockPrices;
      const prices = await observe(env.HN_STORIES, market ? 'market' : 'stocks', () => fetchPrices(true), quoteAvailability);
      if (!prices.some(q => q.price !== null)) {
        await reply(format(prices));
        return;
      }
      const trends = new Map(prices.map(q => [q.symbol, q.trend || []]));
      await sendCards(prices, trends, () => format(prices));
      return;
    }

    if (command === '/calendar') {
      if (args && args !== '7' && args !== '30') {
        await reply('用法：<code>/calendar</code> 或 <code>/calendar 30</code>');
        return;
      }
      const calendar = await observe(env.HN_STORIES, 'calendar', () => fetchCalendar(args === '30' ? 30 : 7),
        value => ({ ok: value.sources.every(source => source.ok),
          detail: value.sources.map(source => `${source.source} ${source.ok ? '正常' : source.error || '不可用'}`).join(' / ') }));
      await reply(formatCalendar(calendar), { disableLinkPreview: true });
      return;
    }

    if (command === '/oil') {
      const prices = await observe(env.HN_STORIES, 'oil', fetchOilPrices,
        value => ({ ok: value.international.every(quote => quote.price !== null) && value.philippines !== null,
          detail: `Yahoo ${value.international.filter(quote => quote.price !== null).length}/2；GasWatch ${value.philippines ? '可用' : '不可用'}` }));
      await reply(formatOilPrices(prices), {
        disableLinkPreview: true,
      });
      console.log(`Sent oil prices: ${prices.international.filter(quote => quote.price !== null).length}/2 international, Philippines ${prices.philippines ? 'available' : 'unavailable'}`);
      return;
    }

    if (isExRateCommand(command)) {
      console.log(`Processing /exrate command for chat ${chatId}`);
      if (!config.currencyApiKey) {
        await observe(env.HN_STORIES, 'exrate', async () => { throw new Error('Missing currency API key'); }).catch(() => {});
        await reply('❌ Currency API key not configured. Please contact the bot admin.');
        return;
      }
      const rates = await observe(env.HN_STORIES, 'exrate', () => fetchExchangeRates(config.currencyApiKey!, env.HN_STORIES),
        () => ({ ok: true, detail: '7 个币种可用（可能来自缓存）' }));
      const message = formatExchangeRates(rates);
      await reply(message);
      console.log(`Sent exchange rates`);
      return;
    }

    if (command === '/top10ars') {
      const articles = await observe(env.HN_STORIES, 'ars', () => getArsTopStories(env.HN_STORIES),
        value => ({ ok: value.length > 0, detail: `${value.length} 条结果（可能来自缓存）` }));
      const message = formatArsArticles(articles);
      await reply(message);
      console.log(`Sent ${articles.length} Ars Technica articles`);
      return;
    }

    if (command === '/top10hn') {
      console.log(`Processing /top10hn for chat ${chatId}`);
      const processedStories = await observe(env.HN_STORIES, 'hn', () => fetchTopHNStories(env.HN_STORIES),
        value => ({ ok: value.length > 0, detail: `${value.length} 条结果（可能来自缓存）` }));
      await observe(env.HN_STORIES, 'telegram', () => sendStoriesRange(config.telegramBotToken, String(chatId), processedStories, 1, 10));
      console.log(`Sent ${processedStories.length} stories`);
    }

    if (isEthCommand(command)) {
      console.log(`Processing /eth command for chat ${chatId}`);
      const message = await observe(env.HN_STORIES, 'eth', () => fetchAndFormatEthBrief(env.HN_STORIES),
        value => ({ ok: !value.startsWith('❌'), detail: 'ETH brief 返回结果（可能来自缓存）' }));
      await reply(message);
      console.log('Sent ETH brief');
      return;
    }
  } catch (error) {
    const reason = error instanceof BriefSnapshotTimeoutError ? error.message : '请稍后重试';
    console.error(`Error handling command ${command}`);
    try {
      await reply(`❌ <b>${escapeHtml(command)}</b> 执行失败\n<code>${escapeHtml(reason)}</code>`);
    } catch {
      console.error('Failed to send error message');
    }
  }
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    switch (controller.cron) {
      case '*/10 * * * *':
        ctx.waitUntil(hydrationAlert().then(async message => {
          if (message) await sendMessage(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, message);
        }));
        break;
      case '0 15-17 * * *': {
        const chatId = env.TELEGRAM_REMINDER_CHAT_ID?.trim();
        if (!chatId) break;
        if (!/^[1-9][0-9]*$/.test(chatId) || !Number.isSafeInteger(Number(chatId))) {
          throw new Error('TELEGRAM_REMINDER_CHAT_ID must be a positive Telegram user ID');
        }
        ctx.waitUntil(sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, '⏰ 记得打卡，提交日报。'));
        break;
      }
      case '30 2 * * *':
        ctx.waitUntil(handleHNDigest(env));
        break;
      case '0 3 * * *':
        ctx.waitUntil(handleScheduled(env));
        break;
      default:
        throw new Error(`Unsupported scheduled cron: ${controller.cron}`);
    }
  },

  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/quotes/')) return quotePage(request, env, url.pathname);
      const briefResponse = await serveBrief(request, env);
      if (briefResponse) return briefResponse;

      if (['/admin/hydration/quote', '/admin/commands/sync', '/admin/webhook/migrate', '/admin/crypto/probe', '/admin/brief/refresh'].includes(url.pathname)) {
        if (request.method !== 'POST') {
          return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
        }
        if (!await hasValidWebhookSecret(request, env.COMMAND_SYNC_TOKEN)) {
          return new Response('Forbidden', { status: 403 });
        }
        if (url.pathname === '/admin/hydration/quote') return new Response(await hydrationQuote());
        if (url.pathname === '/admin/crypto/probe') return Response.json(await probeCryptoSources(env));
        if (url.pathname === '/admin/brief/refresh') return Response.json({ ok: true, briefUrl: await sendBrief(env, true) });
        if (url.pathname === '/admin/webhook/migrate') {
          const result = await migrateWebhook(env);
          const briefUrl = await sendBrief(env);
          return Response.json({ ...result, briefSent: true, briefUrl });
        }
        const language = url.searchParams.get('language') || '';
        if (!['', 'en', 'zh'].includes(language)) return new Response('Unsupported language', { status: 400 });
        return Response.json(await syncCommandMenus(env, language));
      }

      if (url.pathname === '/trigger') {
        if (request.method !== 'POST') {
          return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
        }
        if (!await hasValidWebhookSecret(request, env.TELEGRAM_WEBHOOK_SECRET)) {
          return new Response('Forbidden', { status: 403 });
        }
        await handleScheduled(env);
        return new Response('Triggered successfully', { status: 200 });
      }

      if (url.pathname === '/health') {
        return new Response(
          JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }

      if (url.pathname === '/webhook' && request.method === 'POST') {
        if (!await hasValidWebhookSecret(request, env.TELEGRAM_WEBHOOK_SECRET)) {
          return new Response('Forbidden', { status: 403 });
        }
        const update = (await request.json()) as TelegramUpdate;
        const parsed = parseCommand(update);

        if (parsed?.command) {
          ctx.waitUntil(handleCommand(env, parsed.command, parsed.chatId, parsed.chatType, parsed.userId, parsed.args, url.origin));
        }

        return new Response('OK', { status: 200 });
      }

      return new Response('Not Found', { status: 404 });
    } catch (error) {
      console.error('Error in fetch handler:', error);
      return new Response('Internal Server Error', { status: 500 });
    }
  },
};
