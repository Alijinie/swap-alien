import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  areTestWebhooksEnabled,
  estimatePayoutFeeLamports,
  getLimits,
  getMiniappAddress,
  getPaymentRecipient,
  getPaymentRecipientBech32,
  getSolanaRpcUrl,
  isTestOrdersEnabled,
} from './config.js';
import { retryOrderByAdmin, sanitizeErrorMessage } from './payout.js';
import { getSolUsdPrice } from './price-feed.js';
import {
  alienUnitsForUsdUnits,
  formatAlienUnits,
  formatSolLamports,
  formatUsdUnits,
  publicRate,
  solLamportsForUsdUnits,
} from './pricing.js';
import {
  MAX_FUND_SOL_LAMPORTS,
  PayoutConfigError,
  buildFundPayoutWalletTransaction,
  getConnection,
  getPayoutWalletPubkey,
  getSignatureStatus,
  getSolBalance,
  hasPayoutSecret,
} from './solana.js';
import {
  countOrdersByStatus,
  listRecentOrders,
  serializeOrder,
} from './store.js';

function parsePublicKey(value, label = 'address') {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error(`Missing ${label}`);
  try {
    return new PublicKey(raw).toBase58();
  } catch {
    throw new Error(`Invalid Solana ${label}`);
  }
}

function parseUnits(value, label, { allowZero = false } = {}) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} must be a non-negative integer string of base units`);
  }
  const parsed = BigInt(raw);
  if (!allowZero && parsed <= 0n) {
    throw new Error(`${label} must be greater than zero`);
  }
  return parsed;
}

export async function getAdminState(env, now = Date.now()) {
  const limits = getLimits(env);
  const payoutWallet = getPayoutWalletPubkey(env);
  const rpcConfigured = Boolean(getSolanaRpcUrl(env));
  const paymentRecipient = getPaymentRecipient(env);
  const paymentRecipientBech32 = getPaymentRecipientBech32(env);
  const feeBufferLamports = estimatePayoutFeeLamports(
    limits.priorityFeeMicroLamports,
  );

  let payoutWalletSolLamports = null;
  const errors = [];

  let priceQuote = null;
  try {
    priceQuote = await getSolUsdPrice(env, { now });
  } catch (error) {
    errors.push(sanitizeErrorMessage(error));
  }

  if (rpcConfigured && payoutWallet) {
    const connection = getConnection(env);
    try {
      const lamports = await getSolBalance(connection, payoutWallet);
      payoutWalletSolLamports = String(lamports);
    } catch (error) {
      errors.push(sanitizeErrorMessage(error));
    }
  }

  const [counts, recentRows, failedRows, lateRows] = await Promise.all([
    countOrdersByStatus(env.DB),
    listRecentOrders(env.DB, { limit: 25 }),
    listRecentOrders(env.DB, { status: 'payout_failed', limit: 10 }),
    listRecentOrders(env.DB, { status: 'late_payment', limit: 10 }),
  ]);
  const recentFailures = [...failedRows, ...lateRows]
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))
    .slice(0, 15)
    .map(serializeOrder);

  return {
    status: 200,
    body: {
      payoutWallet,
      payoutSecretConfigured: hasPayoutSecret(env),
      payoutWalletSolLamports,
      minFeeBufferLamports: feeBufferLamports.toString(),
      rpcConfigured,
      webhookKeyConfigured: Boolean(String(env.WEBHOOK_PUBLIC_KEY ?? '').trim()),
      miniappAddress: getMiniappAddress(env) || null,
      paymentRecipient: paymentRecipient || null,
      paymentRecipientBech32,
      paymentRecipientConfigured: Boolean(paymentRecipient),
      testOrdersEnabled: isTestOrdersEnabled(env),
      testWebhooksEnabled: areTestWebhooksEnabled(env),
      rate: publicRate(priceQuote),
      limits: {
        maxUsdPerTx: formatUsdUnits(limits.maxTxUnits),
        maxUsdPerUser: formatUsdUnits(limits.maxUserUnits),
        minUsdPayout: formatUsdUnits(limits.minPayoutUnits),
        maxSolPerTx: priceQuote
          ? formatSolLamports(
              solLamportsForUsdUnits(limits.maxTxUnits, priceQuote.solUsdMicros),
            )
          : null,
        maxAlienPerTx: formatAlienUnits(alienUnitsForUsdUnits(limits.maxTxUnits)),
        orderTtlSeconds: limits.orderTtlSeconds,
      },
      rpcError: errors.length ? errors.join(' ') : null,
      counts,
      recentOrders: recentRows.map(serializeOrder),
      recentFailures,
    },
  };
}

export async function prepareFundWallet(env, body) {
  let lamports;
  try {
    lamports = parseUnits(body?.lamports, 'lamports');
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
  if (lamports > MAX_FUND_SOL_LAMPORTS) {
    return {
      status: 400,
      body: { error: 'SOL amount exceeds the 10 SOL safety cap.' },
    };
  }

  let from;
  try {
    from = parsePublicKey(body?.from, 'source wallet');
  } catch (error) {
    return {
      status: 400,
      body: { error: `${error.message}. Connect a Solana wallet to send SOL.` },
    };
  }

  try {
    const prepared = await buildFundPayoutWalletTransaction(env, {
      from,
      lamports,
    });
    return {
      status: 200,
      body: {
        ...prepared,
        solDisplay: formatSolLamports(lamports),
      },
    };
  } catch (error) {
    const status = error instanceof PayoutConfigError ? 409 : 400;
    return { status, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function getTransactionStatus(env, body) {
  const signature = String(body?.signature ?? '').trim();
  try {
    const decoded = bs58.decode(signature);
    if (decoded.length !== 64) throw new Error('bad length');
  } catch {
    return { status: 400, body: { error: 'Invalid transaction signature' } };
  }

  try {
    const connection = getConnection(env);
    const outcome = await getSignatureStatus(connection, signature);
    return {
      status: 200,
      body: {
        signature,
        status: outcome.status,
        error: outcome.error,
      },
    };
  } catch (error) {
    return { status: 502, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function retryAdminOrder(env, body, now = Date.now()) {
  const invoice = String(body?.invoice ?? '').trim();
  if (!invoice) {
    return { status: 400, body: { error: 'Missing invoice' } };
  }
  return await retryOrderByAdmin(env, invoice, now);
}
