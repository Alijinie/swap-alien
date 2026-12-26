import { formatAlienBech32, normalizeAlienAddress } from './alien-address.js';

export const ALIEN_DECIMALS = 9;
export const USD_DECIMALS = 6;
export const SOL_DECIMALS = 9;
export const ALIEN_UNIT = 10n ** BigInt(ALIEN_DECIMALS); // 1 ALIEN = 1,000,000,000 base units
export const USD_UNIT = 10n ** BigInt(USD_DECIMALS); // $1.00 = 1,000,000 micro-USD units
export const SOL_UNIT = 10n ** BigInt(SOL_DECIMALS); // 1 SOL = 1,000,000,000 lamports

/**
 * Valuation: $0.1001 per 1 ALIEN.
 * $0.1001 = 100,100 micro-USD units (6 decimals); 1 ALIEN = 1e9 base units (9 decimals).
 */
export const PRICE_USD_UNITS_PER_ALIEN_UNIT = 100100n;
export const USD_PER_ALIEN_DISPLAY = '0.1001';

// Sanity bounds for live SOL/USD spot feed ($1.00 to $100,000.00 per SOL).
export const MIN_SOL_USD_MICROS = 1_000_000n;
export const MAX_SOL_USD_MICROS = 100_000_000_000n;

// Maximum allowed drift (in percent) between client quoted SOL/USD price and order creation snapshot.
export const MAX_PRICE_DRIFT_PERCENT = 2n;

// Minimum rent-exempt balance for a new empty Solana system account (0 bytes).
export const MIN_NEW_ACCOUNT_RENT_LAMPORTS = 890_880n;
// Minimum fee buffer kept back when checking whether the payout wallet can fund a transfer.
export const MIN_PAYOUT_FEE_BUFFER_LAMPORTS = 15_000n;

export const DEFAULT_MINIAPP_ADDRESS = '';
export const DEFAULT_SSO_BASE_URL = 'https://sso.alien-api.com';
export const SUPPORTED_WEBHOOK_VERSION = '3';

export const DEFAULT_MAX_USD_UNITS_PER_TX = 1_000_000n; // $1.00 equivalent
export const DEFAULT_MAX_USD_UNITS_PER_USER = 1_000_000n; // $1.00 lifetime equivalent
export const DEFAULT_MIN_USD_UNITS = 10_000n; // $0.01 equivalent
export const DEFAULT_ORDER_TTL_SECONDS = 900; // 15 minutes (payment UI times out at 2 min)
export const DEFAULT_MAX_PENDING_ORDERS = 3;
export const DEFAULT_PRIORITY_FEE_MICROLAMPORTS = 2_000;

export function estimatePayoutFeeLamports(
  priorityFeeMicroLamports = DEFAULT_PRIORITY_FEE_MICROLAMPORTS,
) {
  const baseFee = 5_000n;
  const micro = BigInt(Math.max(0, Number(priorityFeeMicroLamports) || 0));
  const priorityFee = (micro * 200_000n + 999_999n) / 1_000_000n;
  const computed = baseFee + priorityFee;
  return computed > MIN_PAYOUT_FEE_BUFFER_LAMPORTS
    ? computed
    : MIN_PAYOUT_FEE_BUFFER_LAMPORTS;
}

function parseBigIntEnv(value, fallback) {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const parsed = BigInt(raw);
  return parsed > 0n ? parsed : fallback;
}

function parseIntEnv(value, fallback, min, max) {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function getLimits(env) {
  const maxUserUnits = parseBigIntEnv(
    env?.MAX_USD_UNITS_PER_USER ?? env?.MAX_USDC_UNITS_PER_USER,
    DEFAULT_MAX_USD_UNITS_PER_USER,
  );
  let maxTxUnits = parseBigIntEnv(
    env?.MAX_USD_UNITS_PER_TX ?? env?.MAX_USDC_UNITS_PER_TX,
    DEFAULT_MAX_USD_UNITS_PER_TX,
  );
  if (maxTxUnits > maxUserUnits) maxTxUnits = maxUserUnits;

  let minPayoutUnits = parseBigIntEnv(
    env?.MIN_USD_UNITS ?? env?.MIN_USDC_UNITS,
    DEFAULT_MIN_USD_UNITS,
  );
  if (minPayoutUnits > maxTxUnits) minPayoutUnits = 1n;

  return {
    maxTxUnits,
    maxUserUnits,
    minPayoutUnits,
    orderTtlSeconds:
      parseIntEnv(env?.ORDER_TTL_SECONDS, DEFAULT_ORDER_TTL_SECONDS, 60, 3600) ||
      DEFAULT_ORDER_TTL_SECONDS,
    maxPendingOrders:
      parseIntEnv(env?.MAX_PENDING_ORDERS_PER_USER, DEFAULT_MAX_PENDING_ORDERS, 1, 10) ||
      DEFAULT_MAX_PENDING_ORDERS,
    priorityFeeMicroLamports: parseIntEnv(
      env?.PRIORITY_FEE_MICROLAMPORTS,
      DEFAULT_PRIORITY_FEE_MICROLAMPORTS,
      0,
      1_000_000,
    ),
  };
}

export function getMiniappAddress(env) {
  return String(env?.ALIEN_MINIAPP_ADDRESS ?? DEFAULT_MINIAPP_ADDRESS).trim();
}

/**
 * The Alien provider address that receives ALIEN payments (normalized to
 * 32-char lowercase hex whether configured as hex or `aln1...` Bech32).
 */
export function getPaymentRecipient(env) {
  const override = String(env?.ALIEN_PAYMENT_RECIPIENT ?? '').trim();
  const raw = override || getMiniappAddress(env);
  if (!raw) return '';
  return normalizeAlienAddress(raw) ?? raw;
}

export function getPaymentRecipientBech32(env) {
  const recipient = getPaymentRecipient(env);
  return recipient ? formatAlienBech32(recipient) : null;
}

export function getAdminAlienIds(env) {
  return String(env?.ADMIN_ALIEN_IDS ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export function isTestOrdersEnabled(env) {
  return String(env?.ENABLE_TEST_ORDERS ?? '').trim() === 'true';
}

export function areTestWebhooksEnabled(env) {
  return String(env?.ALLOW_TEST_WEBHOOKS ?? '').trim() === 'true';
}

export function getSsoBaseUrl(env) {
  return (
    String(env?.ALIEN_SSO_BASE_URL ?? DEFAULT_SSO_BASE_URL).trim() ||
    DEFAULT_SSO_BASE_URL
  ).replace(/\/+$/, '');
}

export function getSolanaRpcUrl(env) {
  const raw = String(env?.SOLANA_RPC_URL ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    return url.toString();
  } catch {
    return '';
  }
}
