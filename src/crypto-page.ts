import { renderQuotePage } from './crypto-card';
import type { CardQuote } from './crypto-card';
import type { Env } from './types';
import { withTimeout } from './storage';

const QUOTE_TTL = 86400;

type Snapshot = { prices: CardQuote[]; trends: Record<string, number[]>; time: number };

export async function saveQuotePage(env: Env, origin: string | undefined, prices: CardQuote[], trends: Map<string, number[]>): Promise<string | undefined> {
  try {
    const base = new URL(env.BRIEF_BASE_URL || origin || '');
    if (base.protocol !== 'https:' || base.username || base.password) return;
    const id = crypto.randomUUID();
    const snapshot: Snapshot = { prices, trends: Object.fromEntries(trends), time: Date.now() };
    await withTimeout(() => env.HN_STORIES.put('quotes:' + id, JSON.stringify(snapshot), { expirationTtl: QUOTE_TTL }));
    return base.origin + '/quotes/' + id;
  } catch { return undefined; }
}

export async function quotePage(request: Request, env: Env, pathname: string): Promise<Response> {
  const match = /^\/quotes\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(pathname);
  if (!match) return new Response('Not found', { status: 404 });
  if (!['GET','HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  let snapshot: Snapshot | null;
  try { snapshot = await withTimeout(() => env.HN_STORIES.get<Snapshot>('quotes:' + match[1], 'json')); }
  catch { return new Response('行情暂时无法读取', { status: 503 }); }
  if (!snapshot) return new Response('行情已过期或暂不可用', { status: 404 });
  if (Date.now() - snapshot.time >= QUOTE_TTL * 1000) return new Response('行情已过期', { status: 410 });
  const html = request.method === 'HEAD' ? null : renderQuotePage(snapshot.prices, new Map(Object.entries(snapshot.trends)), snapshot.time);
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer' } });
}
