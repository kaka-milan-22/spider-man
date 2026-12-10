import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm?module';
import regular from '../assets/quote-font/regular.txt?raw';
import bold from '../assets/quote-font/bold.txt?raw';
import { cardDetails, drawTrend, stockQuoteTime, type CardQuote } from './crypto-card';

let ready: Promise<void> | undefined;
const fonts = [regular, bold].map(base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0)));

export async function quotePhoto(prices: CardQuote[], trends: Map<string, number[]>): Promise<Blob> {
  await (ready ??= initWasm(wasm));
  const height = prices.length * 67 + 31;
  const cards = prices.map((quote, index) => {
    const coin = cardDetails(quote);
    if (!coin) return '';
    const change = coin.change;
    const color = change === null || change === 0 ? '#a4a5a8' : change > 0 ? '#19b785' : '#ec737a';
    const digits = quote.price !== null && quote.price < 0.01 ? 4 : 2;
    const price = quote.price === null ? 'N/A' : quote.price.toLocaleString('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits});
    const delta = change === null ? 'N/A' : (change > 0 ? '+' : '') + change.toFixed(2) + '%';
    const points = trends.get(coin.id);
    const chart = points && points.length >= 2 ? drawTrend(points, coin.symbol).replace('<svg ', '<svg x="294" y="6" width="256" height="48" ') :
      '<text x="420" y="34" text-anchor="middle" fill="#999da2" font-size="13">No chart</text>';
    return `<g transform="translate(8 ${index * 67 + 7})">
      <rect width="552" height="60" rx="13" fill="#191a1c" stroke="#37383c"/>
      <defs><clipPath id="logo-${coin.symbol}"><circle cx="32" cy="30" r="20"/></clipPath></defs>
      <image clip-path="url(#logo-${coin.symbol})" x="12" y="10" width="40" height="40" xlink:href="${coin.logo}"/>
      <text x="62" y="26" fill="#e8e7e3" font-weight="700" font-size="20">${coin.name}</text>
      <text x="62" y="48" font-size="16"><tspan fill="#a4a5a8">${coin.symbol}</tspan><tspan dx="5" fill="#e8e7e3" font-weight="700">${price}</tspan><tspan dx="5" fill="${color}">${delta}</tspan></text>
      <g color="${color}">${chart}</g></g>`;
  }).join('');
  const footer = prices.some(q => 'changePercent' in q)
    ? 'USD / Regular session / ' + stockQuoteTime(prices) : 'USD  /  24h change  /  7d chart';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="568" height="${height}" font-family="Inter">
    <rect width="100%" height="100%" fill="#111214"/>${cards}
    <text x="14" y="${height - 8}" font-size="13" fill="#a4a5a8">${footer}</text></svg>`;
  const renderer = new Resvg(svg, {font: {fontBuffers: fonts, defaultFontFamily: 'Inter'}, fitTo: {mode: 'width', value: 852}});
  try {
    const image = renderer.render();
    try { return new Blob([new Uint8Array(image.asPng())], {type: 'image/png'}); }
    finally { image.free(); }
  } finally { renderer.free(); }
}
