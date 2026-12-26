import { alienAddressesEqual } from './alien-address.js';
import {
  areTestWebhooksEnabled,
  getPaymentRecipient,
  SUPPORTED_WEBHOOK_VERSION,
} from './config.js';
import { jsonResponse } from './http.js';
import { attemptPayoutForInvoice } from './payout.js';
import {
  completeTestOrder,
  failPayment,
  finalizePayment,
  getOrderRow,
} from './store.js';

export function hexToBytes(hex) {
  const clean = String(hex ?? '').trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Verifies Alien Payments Webhook v3 Ed25519 signature over the raw UTF-8 body.
 * Header: X-Webhook-Signature (hex-encoded Ed25519 signature).
 */
export async function verifyWebhookSignature(publicKeyHex, signatureHex, rawBody) {
  if (!publicKeyHex || !signatureHex || typeof rawBody !== 'string') {
    return false;
  }
  try {
    const publicKey = await crypto.subtle.importKey(
      'raw',
      hexToBytes(publicKeyHex),
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      'Ed25519',
      publicKey,
      hexToBytes(signatureHex),
      new TextEncoder().encode(rawBody),
    );
  } catch {
    return false;
  }
}

/**
 * Cross-checks a webhook payload against the stored order.
 * NOTE: Never compare payload.token with 'ALIEN': Alien normalizes native
 * Aliencoin on network 'alien' to token: 'native'.
 */
export function validatePaymentPayload(payload, order, env) {
  const recipient = getPaymentRecipient(env);
  if (!recipient) {
    return 'Payment recipient is not configured on the server';
  }
  if (!alienAddressesEqual(payload?.recipient, recipient)) {
    return 'Payload recipient does not match the configured provider address';
  }
  if (String(payload?.amount ?? '') !== String(order.alien_units)) {
    return 'Payload amount does not match the order';
  }
  if (String(payload?.network ?? '') !== 'alien') {
    return 'Payload network must be alien';
  }
  if (Number(payload?.decimals) !== 9) {
    return 'Payload decimals must be 9 for ALIEN';
  }
  if (!['finalized', 'failed'].includes(payload?.status)) {
    return `Unknown webhook status: ${String(payload?.status)}`;
  }
  return null;
}

export async function handlePaymentWebhook(request, env, ctx, now = Date.now()) {
  const rawBody = await request.text();
  const signatureHex = request.headers.get('x-webhook-signature') ?? '';
  if (!signatureHex) {
    return {
      status: 401,
      body: { error: 'Missing X-Webhook-Signature header' },
    };
  }

  const version = request.headers.get('x-webhook-version');
  if (version !== null && version !== SUPPORTED_WEBHOOK_VERSION) {
    return {
      status: 400,
      body: {
        error: `Unsupported X-Webhook-Version: ${version}`,
      },
    };
  }

  const publicKeyHex = String(env?.WEBHOOK_PUBLIC_KEY ?? '').trim();
  if (!publicKeyHex) {
    return {
      status: 500,
      body: { error: 'WEBHOOK_PUBLIC_KEY is not configured' },
    };
  }

  const valid = await verifyWebhookSignature(publicKeyHex, signatureHex, rawBody);
  if (!valid) {
    return { status: 401, body: { error: 'Invalid webhook signature' } };
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: 'Invalid JSON payload' } };
  }

  if (!env.DB) {
    return { status: 500, body: { error: 'D1 database binding is not configured' } };
  }

  const invoice = String(payload?.invoice ?? '').trim();
  if (!invoice) {
    return { status: 400, body: { error: 'Missing invoice field' } };
  }

  const order = await getOrderRow(env.DB, invoice);
  if (!order) {
    return { status: 404, body: { error: 'Invoice not found' } };
  }

  const isTestEvent = payload?.test === true;
  const isTestOrder = Boolean(order.is_test);

  if (isTestEvent) {
    if (!areTestWebhooksEnabled(env)) {
      return {
        status: 200,
        body: { ignored: true, reason: 'test-mode-disabled' },
      };
    }
    if (!isTestOrder) {
      return {
        status: 400,
        body: { error: 'Test webhook received for a real order' },
      };
    }
  } else if (isTestOrder) {
    return {
      status: 400,
      body: { error: 'Real webhook received for a test order' },
    };
  }

  const mismatch = validatePaymentPayload(payload, order, env);
  if (mismatch) {
    return { status: 400, body: { error: mismatch } };
  }

  if (payload.status === 'failed') {
    const outcome = await failPayment(
      env,
      invoice,
      payload.txHash ?? null,
      now,
    );
    return {
      status: 200,
      body: { success: true, status: 'failed', outcome: outcome.outcome },
    };
  }

  if (isTestOrder) {
    const outcome = await completeTestOrder(
      env,
      invoice,
      payload.txHash ?? null,
      now,
    );
    return {
      status: 200,
      body: {
        success: true,
        status: outcome.outcome === 'test_completed' ? 'test_completed' : 'duplicate',
        outcome: outcome.outcome,
      },
    };
  }

  const outcome = await finalizePayment(
    env,
    invoice,
    payload.txHash ?? null,
    now,
  );

  if (outcome.outcome === 'paid') {
    // Fulfil asynchronously so the webhook responds quickly; cron retries if
    // the payout doesn't finish here.
    const payoutPromise = attemptPayoutForInvoice(env, invoice, now).catch(
      (error) => {
        console.error('payout attempt failed', invoice, error?.message ?? error);
      },
    );
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(payoutPromise);
    } else {
      await payoutPromise;
    }
    return { status: 200, body: { success: true, status: 'paid' } };
  }

  if (outcome.outcome === 'duplicate') {
    return {
      status: 200,
      body: { success: true, duplicate: true, status: outcome.order?.status },
    };
  }

  if (outcome.outcome === 'late') {
    return { status: 200, body: { success: true, status: 'late_payment' } };
  }

  if (outcome.outcome === 'not_found') {
    return { status: 404, body: { error: 'Invoice not found' } };
  }

  return {
    status: 409,
    body: {
      error: 'Order is not payable in its current state',
      status: outcome.order?.status ?? 'unknown',
    },
  };
}

export function paymentWebhookResult(result, headers = {}) {
  return jsonResponse(result.body, result.status, headers);
}
