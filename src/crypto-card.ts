import { CRYPTO_SYMBOLS, type CryptoPrice } from './crypto';
import { requestFailure, type BriefDiagnostics, type SourceIssue } from './brief-diagnostics';
import { withTimeout, writeCache } from './storage';
import { escapeHtml, displayTime } from './display';
import { MARKET_INSTRUMENTS, marketChange } from './market';
import type { StockPrice } from './stocks';
import { STOCK_LOGOS } from './stock-logos';
import { CRYPTO_LOGOS } from './crypto-logos';

export const coinNames: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', BNB: 'BNB', SOL: 'Solana', TON: 'Toncoin',
  DOT: 'Polkadot', LINK: 'Chainlink', AVAX: 'Avalanche', UNI: 'Uniswap', AAVE: 'Aave', PAXG: 'PAX Gold',
};

export type CardQuote = CryptoPrice | StockPrice;
const stockNames: Record<string, string> = {
  AAPL: 'Apple', NVDA: 'NVIDIA', TSLA: 'Tesla', TSM: 'TSMC', AMZN: 'Amazon',
  MSFT: 'Microsoft', ANT: 'Anthropic', NET: 'Cloudflare', META: 'Meta', GOOGL: 'Alphabet',
};

export function cardDetails(quote: CardQuote) {
  const symbol = quote.symbol;
  if ('changePercent' in quote) {
    const market = MARKET_INSTRUMENTS.find(item => item.symbol === symbol);
    if (market) return { symbol, id: symbol, name: market.label, badge: market.badge, logo: '',
      url: 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol) + '/', change: marketChange(quote) };
    if (!Object.hasOwn(stockNames, symbol)) return;
    return { symbol, id: symbol, name: stockNames[symbol], logo: STOCK_LOGOS[symbol],
      url: 'https://finance.yahoo.com/quote/' + symbol + '/', change: quote.changePercent };
  }
  const coin = CRYPTO_SYMBOLS.find(c => c.symbol === symbol);
  if (coin) return { ...coin, name: coinNames[symbol], logo: CRYPTO_LOGOS[symbol], change: quote.change24h,
    url: 'https://www.coingecko.com/en/coins/' + coin.id };
}

export function marketCards(prices: CardQuote[]) {
  return prices.some(q => MARKET_INSTRUMENTS.some(item => item.symbol === q.symbol));
}

export function formatCardValues(quote: CardQuote, details: NonNullable<ReturnType<typeof cardDetails>>, missing: string) {
  const value = quote.price;
  const yieldQuote = quote.symbol === '^TNX';
  const digits = yieldQuote ? 3 : !details.badge && value !== null && value < 0.01 ? 4 : 2;
  const price = value === null ? missing : (details.badge ? '' : '$') + value.toLocaleString('en-US', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }) + (yieldQuote ? '%' : '');
  const change = details.change;
  const delta = change === null ? null : (change > 0 ? '+' : '') + change.toFixed(yieldQuote ? 1 : 2) + (yieldQuote ? ' bp' : '%');
  return {price, delta};
}

export function stockQuoteTime(prices: CardQuote[]): string {
  const times = prices.flatMap(q => q.updatedAt ? [q.updatedAt] : []);
  if (!times.length) return '';
  const first = displayTime(Math.min(...times) * 1000), last = displayTime(Math.max(...times) * 1000);
  return (first === last ? first : first + ' - ' + last) + ' UTC+8';
}

function validPoints(points: unknown): points is number[] {
  return Array.isArray(points) && points.length >= 2 && points.length <= 200
    && points.every(value => typeof value === 'number' && Number.isFinite(value) && value > 0);
}

async function fetchTrendBatch(apiKey: string | undefined, trends: Map<string, number[]>, attempt: number, diagnostics?: BriefDiagnostics) {
  const startedAt = Date.now();
  const timeoutMs = 5000;
  const signal = AbortSignal.timeout(timeoutMs);
  let httpStatus: number | null = null;
  const issues = new Map<string, string>();
  function warn(reason: string, details: Pick<SourceIssue, 'retryAfter' | 'seriesIssues'> = {}) {
    const missing = CRYPTO_SYMBOLS.filter(coin => !trends.has(coin.id));
    const issue: SourceIssue = {
      source: 'CoinGecko 7d', attempt, reason, httpStatus, elapsedMs: Date.now() - startedAt, timeoutMs,
      missingSymbols: missing.map(coin => coin.symbol), ...details,
    };
    diagnostics?.issues.push(issue);
    console.warn({ event: 'crypto_trends_incomplete', traceId: diagnostics?.traceId, ...issue,
      expectedCount: CRYPTO_SYMBOLS.length, validCount: CRYPTO_SYMBOLS.length - missing.length });
  }
  try {
    const url = new URL('https://api.coingecko.com/api/v3/coins/markets');
    url.search = new URLSearchParams({ vs_currency: 'usd', ids: CRYPTO_SYMBOLS.map(c => c.id).join(','), sparkline: 'true' }).toString();
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey?.trim()) headers['x-cg-demo-api-key'] = apiKey.trim();
    const response = await fetch(url.href, { headers, redirect: 'error', signal });
    httpStatus = response.status;
    if (!response.ok) {
      const retry = response.headers.get('retry-after');
      warn('http_error', { retryAfter: retry && /^\d{1,9}$/.test(retry) ? retry : null });
      return !response.headers.has('retry-after') && (response.status >= 500 || [408, 429].includes(response.status));
    }
    const rows = await response.json() as { id: string; sparkline_in_7d?: { price?: unknown } }[];
    if (!Array.isArray(rows)) {
      warn('unexpected_response_shape');
      return true;
    }
    for (const row of rows) {
      const points = row?.sparkline_in_7d?.price;
      if (!row || !CRYPTO_SYMBOLS.some(coin => coin.id === row.id)) continue;
      if (!Array.isArray(points)) issues.set(row.id, 'missing_prices');
      else if (points.length < 2 || points.length > 200) issues.set(row.id, 'invalid_point_count');
      else if (!validPoints(points)) issues.set(row.id, 'invalid_price');
      else trends.set(row.id, points);
    }
    if (trends.size < CRYPTO_SYMBOLS.length) {
      const seriesIssues = Object.fromEntries(CRYPTO_SYMBOLS.filter(coin => !trends.has(coin.id))
        .map(coin => [coin.symbol, issues.get(coin.id) ?? 'missing_row']));
      warn('incomplete_series', { seriesIssues });
    }
  } catch (error) {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    let reason = httpStatus === null ? 'fetch_error' : 'body_read_error';
    if (signal.aborted || errorName === 'TimeoutError' || errorName === 'AbortError') reason = 'timeout';
    else if (error instanceof SyntaxError) reason = 'invalid_json';
    warn(reason);
  }
  return trends.size < CRYPTO_SYMBOLS.length;
}

export async function fetchCryptoTrends(apiKey?: string) {
  const trends = new Map<string, number[]>();
  await fetchTrendBatch(apiKey, trends, 1);
  return trends;
}

const TREND_KEY = 'brief:crypto-trends:v1';
const TREND_TTL = 48 * 3600;
type TrendCache = { savedAt: number; series: Record<string, unknown> };

export async function fetchBriefTrends(kv: KVNamespace, apiKey?: string, diagnostics?: BriefDiagnostics) {
  const trends = new Map<string, number[]>();
  if (await fetchTrendBatch(apiKey, trends, 1, diagnostics)) {
    await new Promise(resolve => setTimeout(resolve, 200));
    await fetchTrendBatch(apiKey, trends, 2, diagnostics);
  }
  // Only persist complete live batches. A fallback must never extend its own lifetime.
  if (trends.size === CRYPTO_SYMBOLS.length) {
    const snapshot = { savedAt: Date.now(), series: Object.fromEntries(trends) };
    await writeCache(() => kv.put(TREND_KEY, JSON.stringify(snapshot), { expirationTtl: TREND_TTL }));
    return { trends, notice: '' };
  }
  let cached: TrendCache | null = null;
  let cacheReason = 'cache_miss';
  try { cached = await withTimeout(() => kv.get<TrendCache>(TREND_KEY, 'json')); }
  catch (error) { cacheReason = 'KV ' + requestFailure(error); }
  const now = Date.now();
  const symbols: string[] = [];
  let notice = '';
  if (cached && Number.isFinite(cached.savedAt) && cached.savedAt <= now && now - cached.savedAt < TREND_TTL * 1000) {
    for (const { id, symbol } of CRYPTO_SYMBOLS) {
      const points = cached.series?.[id];
      if (!trends.has(id) && validPoints(points)) {
        trends.set(id, points);
        symbols.push(symbol);
      }
    }
    if (symbols.length) notice = 'Crypto 走势使用 ' + displayTime(cached.savedAt) + ' UTC+8 的缓存（' + symbols.join('、') + '）';
  }
  const missingSymbols = CRYPTO_SYMBOLS.filter(c => !trends.has(c.id)).map(c => c.symbol);
  if (missingSymbols.length) {
    if (cached) cacheReason = now - cached.savedAt >= TREND_TTL * 1000 ? 'cache_expired' : 'invalid_cache_series';
    diagnostics?.issues.push({ source: 'Crypto 走势 KV', reason: cacheReason, missingSymbols });
  }
  console.warn({ event: 'brief_crypto_trends_fallback', traceId: diagnostics?.traceId, cachedSymbols: symbols, missingSymbols });
  return { trends, notice };
}

export function formatCryptoCard(quote: CryptoPrice): string {
  const coin = CRYPTO_SYMBOLS.find(c => c.symbol === quote.symbol);
  if (!coin) return escapeHtml(quote.symbol);
  const name = coinNames[coin.symbol];
  const title = name.toUpperCase() === coin.symbol ? name : name + ' · ' + coin.symbol;
  const lines = ['<b>' + title + '</b>'];
  if (quote.price === null) lines.push('暂无报价');
  else {
    const price = quote.price.toLocaleString('en-US', { style: 'currency', currency: 'USD',
      minimumFractionDigits: quote.price < 0.01 ? 4 : 2, maximumFractionDigits: quote.price < 0.01 ? 4 : 2 });
    const change = quote.change24h;
    const delta = change === null ? '涨跌幅暂无' : (change > 0 ? '▲ +' : change < 0 ? '▼ ' : '') + change.toFixed(2) + '%';
    lines.push(price + '    ' + delta + (quote.source === 'Coinbase' ? ' · Coinbase' : ''));
  }
  return '<a href="https://www.coingecko.com/en/coins/' + coin.id + '">' + lines.join('\n') + '</a>';
}

export function formatCryptoPrices(prices: CryptoPrice[]): string {
  if (!prices.length) return '❌ 获取价格失败，请稍后重试';
  const cards = prices.map(quote => formatCryptoCard(quote));
  return '<b>加密货币行情</b>  ·  USD  ·  24h 涨跌\n\n' + cards.join('\n\n');
}

export function drawTrend(values: number[], id: string, label = '近 7 天走势'): string {
  if (values.length < 2) return '<span class="missing">走势暂无</span>';
  const low = Math.min(...values), high = Math.max(...values);
  const path = values.map((value, i) => {
    const x = 400 * i / (values.length - 1);
    const y = high === low ? 29 : 51 - 44 * (value - low) / (high - low);
    return (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }).join(' ');
  return `<svg viewBox="0 0 400 64" preserveAspectRatio="none" role="img" aria-label="${label}">
    <defs><linearGradient id="fill-${id}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${path} L400 64 L0 64Z" fill="url(#fill-${id})"/>
    <path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}

export const QUOTE_CARD_CSS = `
  .card{--accent:#a1a4aa;display:grid;grid-template-columns:48px auto minmax(40px,1fr);gap:10px;align-items:center;margin:12px 0;padding:13px 0 13px 16px;text-decoration:none;color:inherit;border:1px solid #37383c;background:#191a1c;border-radius:16px;overflow:hidden}
  .card.up{--accent:#19b785}.card.down{--accent:#ec737a}.card:hover,.card:focus-visible{background:#242529;border-color:#626369}.card:focus-visible{outline:2px solid #aabcc8;outline-offset:2px}
  .market-badge{display:grid;place-items:center;aspect-ratio:1;border-radius:50%;background:#313943;color:#dae3ec;font:bold 16px sans-serif}
  .card img{display:block;border-radius:50%;object-fit:contain}.quote strong{display:block;font-size:21px;letter-spacing:-.025em;margin-bottom:2px}
  .details{display:flex;align-items:baseline;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:17px}.details span{color:#a4a5a8}.details b{font-weight:650}.details em{font-style:normal;color:var(--accent)}
  .trend{height:54px;display:grid;align-items:center;color:var(--accent);min-width:0}.trend svg{display:block;width:100%;height:100%}.card .missing{color:#909399;text-align:center;font-size:12px}
  @media(max-width:500px){.card{grid-template-columns:36px auto minmax(36px,1fr);gap:8px;padding:10px 0 10px 10px;border-radius:13px}.card img{width:36px;height:36px}.quote strong{font-size:17px}.details{font-size:14px;gap:4px}.trend{height:43px}}
.card .quote-time{display:block;color:#a4a5a8;font-size:11px;margin-top:3px}
`;

export function renderQuoteCards(prices: CardQuote[], trends: Map<string, number[]>, briefTime?: number): string {
  return prices.map(quote => {
    const coin = cardDetails(quote);
    if (!coin) return '<p>' + escapeHtml(quote.symbol) + ' · 暂无报价</p>';
    const stocks = 'changePercent' in quote;
    const quoteTime = quote.updatedAt ? displayTime(quote.updatedAt * 1000) : stocks ? '时间暂无' : displayTime(briefTime ?? 0);
    const timeLabel = briefTime !== undefined ? `<small class="quote-time">${quoteTime}</small>` : '';
    const change = coin.change;
    const direction = change === null || change === 0 ? 'flat' : change > 0 ? 'up' : 'down';
    const {price, delta} = formatCardValues(quote, coin, '暂无报价');
    return `<a class="card ${direction}" href="${coin.url}">
      ${coin.badge ? `<span class="market-badge" aria-hidden="true">${coin.badge}</span>` : `<img src="${coin.logo}" width="48" height="48" alt="">`}
      <div class="quote"><strong>${escapeHtml(coin.name)}</strong><div class="details">${coin.badge ? '' : `<span>${coin.symbol}</span>`}<b>${price}</b><em>${delta ?? '—'}</em></div>${timeLabel}</div>
      <div class="trend">${drawTrend(trends.get(coin.id) || [], coin.symbol, stocks ? '常规交易时段走势' : '近 7 天走势')}</div></a>`;
  }).join('');
}

export function renderQuotePage(prices: CardQuote[], trends: Map<string, number[]>, timestamp: number): string {
  const stocks = prices.some(q => 'changePercent' in q);
  const market = marketCards(prices);
  const title = market ? '市场概览' : stocks ? '股票行情' : '加密货币行情';
  const period = stocks ? '较前收盘 · 常规交易时段走势' : '24h 涨跌 · 7 天走势';
  const footer = stocks ? '报价 ' + stockQuoteTime(prices) + ' · Yahoo Finance' : displayTime(timestamp) + ' UTC+8 · CoinGecko / Coinbase';
  const subtitle = market ? '指数点位 · US 10Y 收益率 · 较前收盘变化（1 bp = 0.01 个百分点）' : 'USD 报价 · ' + period;
  const cards = renderQuoteCards(prices, trends);
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><style>
  *{box-sizing:border-box}html{color-scheme:dark;background:#111214;color:#e8e7e3;font:16px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  body{margin:0}main{max-width:760px;margin:0 auto;padding:32px 18px}header{margin-bottom:16px}h1{font-size:22px;margin:0 0 5px}
  header p,footer{color:#a1a3a7;font-size:12px;margin:0}footer{padding:14px 2px}
  @media(max-width:500px){main{padding:18px 9px}}
  ${QUOTE_CARD_CSS}
  </style><main><header><h1>${title}</h1><p>${subtitle}</p></header>${cards}<footer>${footer}</footer></main></html>`;
}
