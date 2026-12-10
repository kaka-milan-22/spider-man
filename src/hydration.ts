// Hydration V3 main market. Asset Hub USDT/USDC are asset IDs 10/22, DOT is 5.
const RPC = 'https://rpc.hydradx.cloud';
const POOL = '0x1b02E051683b5cfaC5929C25E84adb26ECf87B38';
const assets = {
  USDT: { address: '0x000000000000000000000000000000010000000a', decimals: 6 },
  USDC: { address: '0x0000000000000000000000000000000100000016', decimals: 6 },
  DOT: { address: '0x0000000000000000000000000000000100000005', decimals: 10 },
} as const;
type Symbol = keyof typeof assets;

async function rpc(method: 'eth_call' | 'eth_getBlockByNumber', params: unknown[]): Promise<unknown> {
  const response = await fetch(RPC, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Hydration RPC HTTP ' + response.status);
  const data = await response.json() as { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: unknown } | null;
  if (data?.jsonrpc !== '2.0' || data.id !== 1 || 'error' in data || data.result == null) throw new Error('Hydration RPC failed: ' + method);
  return data.result;
}

async function call(to: string, data: string, block: string, words: number) {
  const result = await rpc('eth_call', [{ to, data }, block]);
  if (typeof result !== 'string' || !/^0x[0-9a-f]+$/i.test(result) || result.length !== 2 + 64 * words) {
    throw new Error('Invalid Hydration contract response');
  }
  return result.slice(2).match(/.{64}/g)!.map(word => BigInt('0x' + word));
}

type LiquidityBasis = 'reserve-balance' | 'borrow-capped';

async function liquidity(symbol: Symbol, block: string, basis: LiquidityBasis) {
  const { address, decimals } = assets[symbol];
  // Aave V3 Pool.getReserveData(address), configuration + token addresses.
  const reserve = await call(POOL, '0x35ea6a75' + address.slice(2).padStart(64, '0'), block, 15);
  const config = reserve[0];
  if (((config >> 48n) & 255n) !== BigInt(decimals) || !reserve[8] || (basis === 'borrow-capped' && !reserve[10])) {
    throw new Error('Unexpected Hydration reserve: ' + symbol);
  }
  const balance = call(address, '0x70a08231' + reserve[8].toString(16).padStart(64, '0'), block, 1);
  if (basis === 'reserve-balance') return (await balance)[0];

  const cap = (config >> 80n) & ((1n << 36n) - 1n);
  const [cash, debt] = await Promise.all([
    balance,
    cap ? call('0x' + reserve[10].toString(16).padStart(40, '0'), '0x18160ddd', block, 1) : [0n],
  ]);
  const headroom = cap * 10n ** BigInt(decimals) - debt[0] - 1n;
  return cap && headroom < cash[0] ? (headroom > 0n ? headroom : 0n) : cash[0];
}

export async function snapshot(symbols: Symbol[], basis: LiquidityBasis = 'borrow-capped') {
  const block = await rpc('eth_getBlockByNumber', ['latest', false]) as { number: string; timestamp: string };
  if (typeof block?.number !== 'string' || typeof block.timestamp !== 'string'
    || !Number.isSafeInteger(Number(block.number)) || !/^0x[0-9a-f]+$/i.test(block.number) || !/^0x[0-9a-f]+$/i.test(block.timestamp)) throw new Error('Invalid block');
  const time = Number(block.timestamp) * 1000;
  if (Math.abs(Date.now() - time) > 180000) throw new Error('Stale Hydration RPC block');
  const rows = await Promise.all(symbols.map(async symbol => ({ symbol, amount: await liquidity(symbol, block.number, basis) })));
  return { block: Number(block.number), time, rows };
}

function formatTime(time: number) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + ' (UTC+8)';
}

function formatAmount(amount: bigint, symbol: Symbol) {
  const decimals = assets[symbol].decimals;
  const digits = amount.toString().padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return BigInt(digits.slice(0, -decimals)).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' ' + symbol;
}

export async function hydrationQuote() {
  const { block, time, rows } = await snapshot(['USDT', 'USDC', 'DOT'], 'reserve-balance');
  return ['Hydration Money Market · Reserve Balance', ...rows.map(r => formatAmount(r.amount, r.symbol)),
    'Block: ' + block, 'Time: ' + formatTime(time)].join('\n');
}

export function alertLevel(amount: bigint) {
  if (amount < 100000_000000n) return 'CRITICAL';
  if (amount < 150000_000000n) return 'WARNING';
  return null;
}

export async function hydrationAlert() {
  const title = '🚨 Hydration USDT Liquidity Alert';
  try {
    const { time, rows: [usdt] } = await snapshot(['USDT']);
    const level = alertLevel(usdt.amount);
    return level ? [title, '', 'Level: ' + level, 'Available Liquidity: ' + formatAmount(usdt.amount, 'USDT'),
      'Time: ' + formatTime(time)].join('\n') : null;
  } catch (error) {
    console.error('Hydration read failed', error);
    return [title, '', 'Level: RPC ERROR', 'Available Liquidity: unavailable', 'Time: ' + formatTime(Date.now())].join('\n');
  }
}
