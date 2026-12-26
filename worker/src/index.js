import { PublicKey } from '@solana/web3.js';
import {
  getAdminState,
  getTransactionStatus,
  lookupWsolAddress,
  prepareApprove,
  prepareFundFee,
  prepareWrap,
  retryAdminOrder,
  setTreasuryAccount,
} from './admin.js';
import { isAdminIdentity, verifyBearerRequest } from './auth.js';
import {
  getAdminAlienIds,
  getDefaultTreasuryOwner,
  getLimits,
  getMiniappAddress,
  getPaymentRecipient,
  getWsolMint,
  isTestOrdersEnabled,
} from './config.js';
import {
  errorResponse,
  getCorsHeaders,
  jsonResponse,
  readJsonBody,
} from './http.js';
import { processCron, sanitizeErrorMessage } from './payout.js';
import { getSolUsdPrice } from './price-feed.js';
import {
  QuoteError,
  alienUnitsForUsdUnits,
  formatAlienUnits,
  formatSolLamports,
  formatUsdUnits,
  isPriceWithinTolerance,
  publicRate,
  quoteOrder,
  solLamportsForUsdUnits,
} from './pricing.js';
import {
  cancelOrder,
  createOrder,
  expirePendingOrders,
  getOrderRow,
  getQuotaSummary,
  getTreasurySettings,
  listOrdersForSubject,
  serializeOrder,
} from './store.js';
import { handlePaymentWebhook } from './webhook.js';

const SITE_HEADERS = {
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

async function buildPublicConfig(env, now = Date.now()) {
  const limits = getLimits(env);
  const miniapp = getMiniappAddress(env);
  const treasury = await getTreasurySettings(env.DB, env);

  let priceQuote = null;
  let priceError = null;
  try {
    priceQuote = await getSolUsdPrice(env, { now });
  } catch (error) {
    priceError = sanitizeErrorMessage(error);
  }

  return {
    miniapp,
    providerAddress: miniapp,
    paymentRecipient: getPaymentRecipient(env),
    treasuryOwner: treasury.owner || getDefaultTreasuryOwner(env),
    wsolMint: getWsolMint(env),
    rate: publicRate(priceQuote),
    priceError,
    maxUsdPerTx: formatUsdUnits(limits.maxTxUnits),
    maxUsdPerUser: formatUsdUnits(limits.maxUserUnits),
    minUsdPayout: formatUsdUnits(limits.minPayoutUnits),
    maxSolPerTx: priceQuote
      ? formatSolLamports(
          solLamportsForUsdUnits(limits.maxTxUnits, priceQuote.solUsdMicros),
        )
      : null,
    minSolPayout: priceQuote
      ? formatSolLamports(
          solLamportsForUsdUnits(limits.minPayoutUnits, priceQuote.solUsdMicros),
        )
      : null,
    maxAlienPerTx: formatAlienUnits(alienUnitsForUsdUnits(limits.maxTxUnits)),
    testModeEnabled: isTestOrdersEnabled(env),
    adminEnabled: getAdminAlienIds(env).length > 0,
  };
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function routeRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const now = Date.now();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: getCorsHeaders(request, env) });
  }

  const cors = { ...getCorsHeaders(request, env), ...SITE_HEADERS };

  if (path === '/health' && method === 'GET') {
    return jsonResponse({ ok: true, service: 'swap-alien-api' }, 200, cors);
  }

  if (path === '/api/config' && method === 'GET') {
    return jsonResponse(await buildPublicConfig(env, now), 200, {
      ...cors,
      'Cache-Control': 'public, max-age=15',
    });
  }

  if (path === '/api/webhooks/payment' && method === 'POST') {
    const result = await handlePaymentWebhook(request, env, ctx, now);
    return jsonResponse(result.body, result.status, SITE_HEADERS);
  }

  if (!path.startsWith('/api/')) {
    return errorResponse('Not found', 404, cors);
  }

  if (path === '/api/me' && method === 'GET') {
    const identity = await verifyBearerRequest(request, env);
    await expirePendingOrders(env, now, { subject: identity.subject });
    const limits = getLimits(env);
    const [quota, orders] = await Promise.all([
      getQuotaSummary(env, identity.subject, limits.maxUserUnits),
      listOrdersForSubject(env.DB, identity.subject, 25),
    ]);
    return jsonResponse(
      {
        subject: identity.subject,
        isAdmin: isAdminIdentity(identity, env),
        quota,
        orders: orders.map(serializeOrder),
      },
      200,
      cors,
    );
  }

  if (path === '/api/orders' && method === 'POST') {
    const identity = await verifyBearerRequest(request, env);
    const body = await readJsonBody(request);
    if (!body) return errorResponse('Invalid JSON body', 400, cors);

    const recipient = getPaymentRecipient(env);
    if (!recipient) {
      return errorResponse(
        'Swap is not configured yet: provider address is missing.',
        503,
        cors,
      );
    }

    let payoutAddress;
    try {
      payoutAddress = new PublicKey(
        String(body.payoutAddress ?? '').trim(),
      ).toBase58();
    } catch {
      return errorResponse(
        'Connect your Alien Solana wallet so we have a SOL payout address.',
        400,
        cors,
      );
    }

    const wantsTest = body.test === true;
    if (wantsTest && !isTestOrdersEnabled(env)) {
      return errorResponse('Test orders are disabled.', 403, cors);
    }

    let priceQuote;
    try {
      priceQuote = await getSolUsdPrice(env, { now });
    } catch (error) {
      return errorResponse(
        sanitizeErrorMessage(error),
        503,
        cors,
        { code: 'price_unavailable' },
      );
    }

    const quotedRaw = String(body.quotedSolUsdMicros ?? '').trim();
    if (quotedRaw) {
      if (!/^\d+$/.test(quotedRaw)) {
        return errorResponse('Invalid quotedSolUsdMicros value.', 400, cors, {
          code: 'invalid_request',
        });
      }
      if (!isPriceWithinTolerance(BigInt(quotedRaw), priceQuote.solUsdMicros)) {
        return errorResponse(
          'SOL price moved while preparing your swap. Please review the updated quote and try again.',
          409,
          cors,
          { code: 'price_moved', rate: publicRate(priceQuote) },
        );
      }
    }

    const limits = getLimits(env);
    let quote;
    try {
      quote = quoteOrder(
        {
          alienUnits: body.alienUnits,
          usdUnits: body.usdUnits,
          solLamports: body.solLamports,
        },
        limits,
        priceQuote.solUsdMicros,
      );
    } catch (error) {
      if (error instanceof QuoteError) {
        return errorResponse(error.message, 400, cors, { code: error.code });
      }
      if (error instanceof Error && /non-negative integer/.test(error.message)) {
        return errorResponse('Amount must be a valid number.', 400, cors, {
          code: 'invalid_amount',
        });
      }
      throw error;
    }

    const created = await createOrder(
      env,
      {
        subject: identity.subject,
        quote,
        payoutAddress,
        isTest: wantsTest,
      },
      limits,
      now,
    );
    if (created.error) {
      return errorResponse(created.error, created.status, cors, {
        code: created.code,
        ...(created.quota ? { quota: created.quota } : {}),
      });
    }

    return jsonResponse(
      {
        order: serializeOrder(created.order),
        payment: {
          recipient,
          token: 'ALIEN',
          network: 'alien',
          amount: created.order.alien_units,
        },
      },
      201,
      cors,
    );
  }

  const cancelMatch = path.match(/^\/api\/orders\/([^/]+)\/cancel$/);
  if (cancelMatch && method === 'POST') {
    const identity = await verifyBearerRequest(request, env);
    const invoice = safeDecode(cancelMatch[1]);
    const order = await cancelOrder(env, invoice, identity.subject, now);
    if (!order) {
      return errorResponse('Order not found', 404, cors);
    }
    if (order.status !== 'cancelled') {
      return errorResponse(
        `Order can no longer be cancelled (status: ${order.status}).`,
        409,
        cors,
      );
    }
    return jsonResponse({ order: serializeOrder(order) }, 200, cors);
  }

  const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch && method === 'GET') {
    const identity = await verifyBearerRequest(request, env);
    const invoice = safeDecode(orderMatch[1]);
    let order = await getOrderRow(env.DB, invoice);
    if (!order || order.subject !== identity.subject) {
      return errorResponse('Order not found', 404, cors);
    }
    if (order.status === 'pending' && order.expires_at <= now) {
      await expirePendingOrders(env, now, {
        subject: identity.subject,
        limit: 50,
      });
      order = await getOrderRow(env.DB, invoice);
    }
    return jsonResponse({ order: serializeOrder(order) }, 200, cors);
  }

  if (path === '/api/admin' || path.startsWith('/api/admin/')) {
    const identity = await verifyBearerRequest(request, env);
    if (!isAdminIdentity(identity, env)) {
      return errorResponse('Admin access required', 403, cors);
    }

    let result;
    if (path === '/api/admin/state' && method === 'GET') {
      result = await getAdminState(env, now);
    } else if (method === 'POST') {
      const body = await readJsonBody(request);
      if (!body) return errorResponse('Invalid JSON body', 400, cors);

      if (path === '/api/admin/lookup-wsol') {
        result = await lookupWsolAddress(env, body);
      } else if (path === '/api/admin/treasury') {
        result = await setTreasuryAccount(env, body, now);
      } else if (path === '/api/admin/prepare-wrap') {
        result = await prepareWrap(env, body);
      } else if (path === '/api/admin/prepare-approve') {
        result = await prepareApprove(env, body);
      } else if (path === '/api/admin/prepare-fund-fee') {
        result = await prepareFundFee(env, body);
      } else if (path === '/api/admin/tx-status') {
        result = await getTransactionStatus(env, body);
      } else if (path === '/api/admin/retry') {
        result = await retryAdminOrder(env, body, now);
      } else {
        return errorResponse('Not found', 404, cors);
      }
    } else {
      return errorResponse('Not found', 404, cors);
    }

    return jsonResponse(result.body, result.status, cors);
  }

  return errorResponse('Not found', 404, cors);
}

export async function handleRequest(request, env, ctx = null) {
  let cors;
  try {
    return await routeRequest(request, env, ctx);
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error('swap-alien request error', error?.stack ?? error);
    }
    try {
      cors = getCorsHeaders(request, env);
    } catch {
      cors = {};
    }
    const message =
      status === 500 ? 'Internal server error' : String(error?.message ?? 'Request failed');
    return errorResponse(message, status, { ...cors, ...SITE_HEADERS });
  }
}

export default {
  async fetch(request, env, ctx) {
    return await handleRequest(request, env, ctx);
  },
  async scheduled(event, env, ctx) {
    const task = processCron(env, event?.scheduledTime ?? Date.now())
      .then((summary) => {
        console.log('swap-alien cron', JSON.stringify(summary));
        return summary;
      })
      .catch((error) => {
        console.error('swap-alien cron failed', error?.stack ?? error);
      });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    } else {
      await task;
    }
  },
};

export { buildPublicConfig };
