export const ALIEN_DECIMALS = 9;
export const USDC_DECIMALS = 6;
export const ALIEN_UNIT = 10n ** BigInt(ALIEN_DECIMALS); // 1 ALIEN = 1,000,000,000 base units
export const USDC_UNIT = 10n ** BigInt(USDC_DECIMALS); // 1 USDC = 1,000,000 base units

/**
 * Swap rate: 0.1001 USDC per 1 ALIEN.
 * 0.1001 USDC = 100,100 USDC base units (6 decimals); 1 ALIEN = 1e9 base units (9 decimals).
 */
export const PRICE_USDC_UNITS_PER_ALIEN_UNIT = 100100n;
export const USDC_PER_ALIEN_DISPLAY = '0.1001';

export const USDC_MINT_DEFAULT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const DEFAULT_MINIAPP_ADDRESS = '';
export const DEFAULT_SSO_BASE_URL = 'https://sso.alien-api.com';
export const SUPPORTED_WEBHOOK_VERSION = '3';

export const DEFAULT_MAX_USDC_UNITS_PER_TX = 1_000_000n; // 1 USDC
export const DEFAULT_MAX_USDC_UNITS_PER_USER = 1_000_000n; // 1 USDC lifetime
export const DEFAULT_MIN_USDC_UNITS = 10_000n; // 0.01 USDC
export const DEFAULT_ORDER_TTL_SECONDS = 900; // 15 minutes (payment UI times out at 2 min)
export const DEFAULT_MAX_PENDING_ORDERS = 3;
export const DEFAULT_PRIORITY_FEE_MICROLAMPORTS = 2_000;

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
    env?.MAX_USDC_UNITS_PER_USER,
    DEFAULT_MAX_USDC_UNITS_PER_USER,
  );
  let maxTxUnits = parseBigIntEnv(
    env?.MAX_USDC_UNITS_PER_TX,
    DEFAULT_MAX_USDC_UNITS_PER_TX,
  );
  if (maxTxUnits > maxUserUnits) maxTxUnits = maxUserUnits;

  let minPayoutUnits = parseBigIntEnv(
    env?.MIN_USDC_UNITS,
    DEFAULT_MIN_USDC_UNITS,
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

/** The Alien provider address that receives ALIEN payments and is the JWT audience. */
export function getPaymentRecipient(env) {
  const override = String(env?.ALIEN_PAYMENT_RECIPIENT ?? '').trim();
  return override || getMiniappAddress(env);
}

export function getUsdcMint(env) {
  return String(env?.USDC_MINT ?? '').trim() || USDC_MINT_DEFAULT;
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
