import {
  DEFAULT_TREASURY_OWNER,
  MAX_SOL_USD_MICROS,
  MIN_SOL_USD_MICROS,
  USD_DECIMALS,
} from './config.js';

const PRICE_CACHE_TTL_MS = 30_000;
const FETCH_TIMEOUT_MS = 4_000;

let cachedQuote = null;

/**
 * Parses a positive decimal USD price string (e.g. "185.42") into integer
 * micro-USD units (6 decimals) without floating-point rounding drift.
 */
export function parseUsdPriceToMicros(raw) {
  const value = String(raw ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  const padded = fraction.slice(0, USD_DECIMALS).padEnd(USD_DECIMALS, '0');
  try {
    const micros = BigInt(whole) * 10n ** BigInt(USD_DECIMALS) + BigInt(padded);
    if (micros < MIN_SOL_USD_MICROS || micros > MAX_SOL_USD_MICROS) return null;
    return micros;
  } catch {
    return null;
  }
}

export function formatUsdMicros(micros) {
  const value = BigInt(micros);
  const whole = value / 1_000_000n;
  const cents = ((value % 1_000_000n) / 10_000n).toString().padStart(2, '0');
  return `${whole}.${cents}`;
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'swap-alien-api/1.0' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const PROVIDERS = [
  {
    name: 'coinbase',
    url: 'https://api.coinbase.com/v2/prices/SOL-USD/spot',
    extract(json) {
      return json?.data?.amount;
    },
  },
  {
    name: 'kraken',
    url: 'https://api.kraken.com/0/public/Ticker?pair=SOLUSD',
    extract(json) {
      const result = json?.result;
      if (!result || typeof result !== 'object') return null;
      const first = Object.values(result)[0];
      return Array.isArray(first?.c) ? first.c[0] : null;
    },
  },
  {
    name: 'binance',
    url: 'https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT',
    extract(json) {
      return json?.price;
    },
  },
];

export function resetSolPriceCache() {
  cachedQuote = null;
}

/**
 * Fetches live SOL/USD spot price in micro-USD (1 USD = 1_000_000).
 * Supports `env.SOL_PRICE_USD_MICROS` override for deterministic testing/local dev.
 */
export async function getSolUsdPrice(
  env,
  { fetchImpl = globalThis.fetch, now = Date.now(), bypassCache = false } = {},
) {
  const overrideRaw = String(env?.SOL_PRICE_USD_MICROS ?? '').trim();
  if (overrideRaw) {
    if (!/^\d+$/.test(overrideRaw)) {
      throw new Error('SOL_PRICE_USD_MICROS must be a positive integer string.');
    }
    const micros = BigInt(overrideRaw);
    if (micros < MIN_SOL_USD_MICROS || micros > MAX_SOL_USD_MICROS) {
      throw new Error('SOL_PRICE_USD_MICROS is outside sanity bounds.');
    }
    return {
      solUsdMicros: micros,
      solUsdDisplay: formatUsdMicros(micros),
      source: 'override',
      updatedAt: now,
    };
  }

  if (
    !bypassCache &&
    cachedQuote &&
    now - cachedQuote.updatedAt < PRICE_CACHE_TTL_MS &&
    now >= cachedQuote.updatedAt
  ) {
    return cachedQuote;
  }

  const errors = [];
  for (const provider of PROVIDERS) {
    try {
      const json = await fetchJsonWithTimeout(provider.url, fetchImpl);
      const micros = parseUsdPriceToMicros(provider.extract(json));
      if (!micros) {
        errors.push(`${provider.name}: invalid price`);
        continue;
      }
      const quote = {
        solUsdMicros: micros,
        solUsdDisplay: formatUsdMicros(micros),
        source: provider.name,
        updatedAt: now,
      };
      cachedQuote = quote;
      return quote;
    } catch (error) {
      errors.push(`${provider.name}: ${error?.message ?? 'failed'}`);
    }
  }

  throw new Error(
    `Unable to fetch live SOL/USD price right now (${errors.join('; ')}).`,
  );
}

export { DEFAULT_TREASURY_OWNER };
