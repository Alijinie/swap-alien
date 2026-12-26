import test from 'node:test';
import assert from 'node:assert/strict';
import { getLimits } from '../src/config.js';
import { quoteOrder } from '../src/pricing.js';
import {
  cancelOrder,
  createOrder,
  expirePendingOrders,
  getOrderRow,
  getQuotaSummary,
  serializeOrder,
} from '../src/store.js';
import { getPayoutWalletPubkey } from '../src/solana.js';
import { processCron, retryOrderByAdmin } from '../src/payout.js';
import { handlePaymentWebhook } from '../src/webhook.js';
import {
  createTestD1,
  createWebhookKeys,
  makeSignedWebhookRequest,
} from './helpers/d1.mjs';

const PAYOUT_ADDRESS = '11111111111111111111111111111111';
const SOL_PRICE_200_USD = 200_000_000n;
const RECIPIENT_HEX = '0000000101000000000044a435d92572';
const RECIPIENT_BECH32 = 'aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auw';

function makeEnv(overrides = {}) {
  const DB = createTestD1();
  const keys = createWebhookKeys();
  const env = {
    DB,
    ALIEN_MINIAPP_ADDRESS: '0000000e04000000000021faa0b3c6bd',
    ALIEN_PAYMENT_RECIPIENT: RECIPIENT_HEX,
    DELEGATE_PUBKEY: '9bEdMtXpTtGkr3VQJBCnQdz9RqAArqLQv3c8R8HSFpgb',
    WEBHOOK_PUBLIC_KEY: keys.publicKeyHex,
    SOL_PRICE_USD_MICROS: SOL_PRICE_200_USD.toString(),
    ...overrides,
  };
  return { env, keys };
}

async function makeOrder(
  env,
  { subject = 'user-1', usdUnits = '250000', now = 1000, isTest = false } = {},
) {
  const limits = getLimits(env);
  const quote = quoteOrder({ usdUnits }, limits, SOL_PRICE_200_USD);
  const result = await createOrder(
    env,
    { subject, quote, payoutAddress: PAYOUT_ADDRESS, isTest },
    limits,
    now,
  );
  assert.ok(result.order, result.error);
  return result.order;
}

function paymentPayload(env, order, overrides = {}) {
  return {
    invoice: order.invoice,
    recipient: env.ALIEN_PAYMENT_RECIPIENT || env.ALIEN_MINIAPP_ADDRESS,
    amount: order.alien_units,
    network: 'alien',
    decimals: 9,
    token: 'native',
    status: 'finalized',
    txHash: `tx-${order.invoice}`,
    ...overrides,
  };
}

test('payout wallet resolves from DELEGATE_PUBKEY and webhook accepts Bech32 recipient', async () => {
  const { env, keys } = makeEnv();
  assert.equal(
    getPayoutWalletPubkey(env),
    '9bEdMtXpTtGkr3VQJBCnQdz9RqAArqLQv3c8R8HSFpgb',
  );
  const order = await makeOrder(env, { usdUnits: '250000' });
  const payload = paymentPayload(env, order, { recipient: RECIPIENT_BECH32 });
  const result = await handlePaymentWebhook(
    makeSignedWebhookRequest(payload, keys),
    env,
    null,
    5000,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { success: true, status: 'paid' });
  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'payout_failed');
  assert.match(row.failure_reason, /SOLANA_RPC_URL/);
});

test('order creation reserves USD-equivalent quota, stores SOL lamports, and cancel releases it', async () => {
  const { env } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000' });

  const serialized = serializeOrder(order);
  assert.equal(serialized.usdUnits, '250000');
  assert.equal(serialized.solLamports, '1250000'); // $0.25 at $200/SOL = 0.00125 SOL
  assert.equal(serialized.solUsdMicros, '200000000');

  let quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '250000');
  assert.equal(quota.usedUnits, '0');
  assert.equal(quota.remainingUnits, '750000');

  const cancelled = await cancelOrder(env, order.invoice, 'user-1', 2000);
  assert.equal(cancelled.status, 'cancelled');
  quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
  assert.equal(quota.remainingUnits, '1000000');

  // Cancelling again does not double release or succeed.
  const again = await cancelOrder(env, order.invoice, 'user-1', 3000);
  assert.equal(again.status, 'cancelled');
  quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
});

test('lifetime cap and pending order limit are enforced', async () => {
  const { env } = makeEnv();
  await makeOrder(env, { usdUnits: '600000' });

  const limits = getLimits(env);
  const overQuote = quoteOrder({ usdUnits: '500000' }, limits, SOL_PRICE_200_USD);
  const over = await createOrder(
    env,
    { subject: 'user-1', quote: overQuote, payoutAddress: PAYOUT_ADDRESS, isTest: false },
    limits,
    1000,
  );
  assert.equal(over.status, 409);
  assert.equal(over.code, 'user_cap');
  assert.equal(over.quota.remainingUnits, '400000');

  // Different user can still create orders; 3 pending max.
  await makeOrder(env, { subject: 'user-2', usdUnits: '10000' });
  await makeOrder(env, { subject: 'user-2', usdUnits: '10000' });
  await makeOrder(env, { subject: 'user-2', usdUnits: '10000' });
  const quote = quoteOrder({ usdUnits: '10000' }, limits, SOL_PRICE_200_USD);
  const tooMany = await createOrder(
    env,
    { subject: 'user-2', quote, payoutAddress: PAYOUT_ADDRESS, isTest: false },
    limits,
    1000,
  );
  assert.equal(tooMany.status, 429);
  assert.equal(tooMany.code, 'too_many_pending');
});

test('expiring pending orders releases reserved quota', async () => {
  const { env } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000', now: 1000 });
  assert.equal(order.expires_at, 1000 + 900_000);

  const expiredCount = await expirePendingOrders(env, 1000 + 900_000 + 1);
  assert.equal(expiredCount, 1);
  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'expired');
  const quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
  assert.equal(quota.usedUnits, '0');
});

test('finalized payment converts reservation to used and triggers payout attempt', async () => {
  const { env, keys } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000' });
  const payload = paymentPayload(env, order);

  const waitUntilPromises = [];
  const request = makeSignedWebhookRequest(payload, keys);
  const result = await handlePaymentWebhook(
    request,
    env,
    { waitUntil: (promise) => waitUntilPromises.push(promise) },
    5000,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { success: true, status: 'paid' });
  assert.equal(waitUntilPromises.length, 1);
  await Promise.all(waitUntilPromises);

  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'payout_failed');
  assert.equal(row.payment_tx, payload.txHash);
  assert.equal(row.paid_at, 5000);
  assert.match(row.failure_reason, /SOLANA_RPC_URL/);

  const quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
  assert.equal(quota.usedUnits, '250000');

  // Duplicate webhook is idempotent (no double quota, no new payout attempt).
  const dup = await handlePaymentWebhook(
    makeSignedWebhookRequest(payload, keys),
    env,
    { waitUntil: (promise) => waitUntilPromises.push(promise) },
    6000,
  );
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);
  assert.equal(waitUntilPromises.length, 1);
  const quotaAfter = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quotaAfter.usedUnits, '250000');
});

test('failed payment releases reservation and marks order payment_failed', async () => {
  const { env, keys } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000' });
  const payload = paymentPayload(env, order, { status: 'failed', txHash: null });

  const result = await handlePaymentWebhook(
    makeSignedWebhookRequest(payload, keys),
    env,
    null,
    5000,
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.status, 'failed');
  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'payment_failed');
  const quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
  assert.equal(quota.usedUnits, '0');
});

test('webhook rejects invalid signature, wrong recipient, wrong amount, unknown invoice', async () => {
  const { env, keys } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000' });

  const badSig = await handlePaymentWebhook(
    makeSignedWebhookRequest(paymentPayload(env, order), keys, {
      signature: '00'.repeat(64),
    }),
    env,
    null,
    5000,
  );
  assert.equal(badSig.status, 401);

  const wrongRecipient = await handlePaymentWebhook(
    makeSignedWebhookRequest(
      paymentPayload(env, order, { recipient: 'b'.repeat(32) }),
      keys,
    ),
    env,
    null,
    5000,
  );
  assert.equal(wrongRecipient.status, 400);
  assert.match(wrongRecipient.body.error, /recipient/);

  const wrongAmount = await handlePaymentWebhook(
    makeSignedWebhookRequest(paymentPayload(env, order, { amount: '1' }), keys),
    env,
    null,
    5000,
  );
  assert.equal(wrongAmount.status, 400);

  const unknown = await handlePaymentWebhook(
    makeSignedWebhookRequest(paymentPayload(env, order, { invoice: 'nope' }), keys),
    env,
    null,
    5000,
  );
  assert.equal(unknown.status, 404);

  // Order must remain untouched / pending after rejected webhooks.
  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'pending');
});

test('payment after expiry becomes late_payment and admin retry enforces quota', async () => {
  const { env, keys } = makeEnv();
  const order = await makeOrder(env, { usdUnits: '250000', now: 1000 });

  const cronSummary = await processCron(env, 1000 + 900_000 + 1);
  assert.equal(cronSummary.expired, 1);
  assert.equal((await getOrderRow(env.DB, order.invoice)).status, 'expired');

  const late = await handlePaymentWebhook(
    makeSignedWebhookRequest(paymentPayload(env, order), keys),
    env,
    null,
    2000 + 900_000,
  );
  assert.equal(late.status, 200);
  assert.equal(late.body.status, 'late_payment');
  const lateRow = await getOrderRow(env.DB, order.invoice);
  assert.equal(lateRow.status, 'late_payment');
  assert.equal(lateRow.payment_tx, `tx-${order.invoice}`);

  const quotaBefore = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quotaBefore.usedUnits, '0');

  const retried = await retryOrderByAdmin(env, order.invoice, 3000 + 900_000);
  assert.equal(retried.status, 200);
  assert.equal(retried.body.outcome, 'payout_failed');
  assert.equal(retried.body.order.status, 'payout_failed');
  assert.equal(retried.body.order.paidAt, 2000 + 900_000);

  const quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.usedUnits, '250000');
  assert.equal(quota.reservedUnits, '0');

  // Retrying payout_failed does not charge quota a second time.
  const retriedAgain = await retryOrderByAdmin(env, order.invoice, 4000 + 900_000);
  assert.equal(retriedAgain.status, 200);
  const quotaAfter = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quotaAfter.usedUnits, '250000');
});

test('test orders never touch quota and require test-enabled webhooks', async () => {
  const { env, keys } = makeEnv({ ENABLE_TEST_ORDERS: 'true' });
  const order = await makeOrder(env, { usdUnits: '250000', isTest: true });
  const quota = await getQuotaSummary(env, 'user-1', 1_000_000n);
  assert.equal(quota.reservedUnits, '0');
  assert.equal(quota.usedUnits, '0');

  const payload = paymentPayload(env, order, { test: true });

  // Test webhooks ignored when ALLOW_TEST_WEBHOOKS is false.
  const ignored = await handlePaymentWebhook(
    makeSignedWebhookRequest(payload, keys),
    env,
    null,
    5000,
  );
  assert.equal(ignored.status, 200);
  assert.equal(ignored.body.ignored, true);
  assert.equal((await getOrderRow(env.DB, order.invoice)).status, 'pending');

  const testEnv = { ...env, ALLOW_TEST_WEBHOOKS: 'true' };
  const completed = await handlePaymentWebhook(
    makeSignedWebhookRequest(payload, keys),
    testEnv,
    null,
    5000,
  );
  assert.equal(completed.status, 200);
  assert.equal(completed.body.status, 'test_completed');
  const row = await getOrderRow(env.DB, order.invoice);
  assert.equal(row.status, 'completed');
  assert.equal(row.paid_at, 5000);
  assert.equal(row.completed_at, 5000);
});

test('test webhook for real order and real webhook for test order are rejected', async () => {
  const { env, keys } = makeEnv({
    ENABLE_TEST_ORDERS: 'true',
    ALLOW_TEST_WEBHOOKS: 'true',
  });
  const realOrder = await makeOrder(env, { usdUnits: '250000', isTest: false });
  const testOrder = await makeOrder(env, { usdUnits: '250000', isTest: true });

  const testForReal = await handlePaymentWebhook(
    makeSignedWebhookRequest(
      paymentPayload(env, realOrder, { test: true }),
      keys,
    ),
    env,
    null,
    5000,
  );
  assert.equal(testForReal.status, 400);
  assert.match(testForReal.body.error, /Test webhook received for a real order/);

  const realForTest = await handlePaymentWebhook(
    makeSignedWebhookRequest(paymentPayload(env, testOrder), keys),
    env,
    null,
    5000,
  );
  assert.equal(realForTest.status, 400);
  assert.match(realForTest.body.error, /Real webhook received for a test order/);

  assert.equal((await getOrderRow(env.DB, realOrder.invoice)).status, 'pending');
  assert.equal((await getOrderRow(env.DB, testOrder.invoice)).status, 'pending');
});
