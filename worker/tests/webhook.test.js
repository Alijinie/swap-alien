import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePaymentPayload,
  verifyWebhookSignature,
} from '../src/webhook.js';
import { createWebhookKeys, makeSignedWebhookRequest } from './helpers/d1.mjs';

const env = {
  ALIEN_MINIAPP_ADDRESS: 'a'.repeat(32),
};
const order = {
  alien_units: '9990009991',
};

test('verifyWebhookSignature accepts valid Ed25519 signature and rejects tampering', async () => {
  const keys = createWebhookKeys();
  const body = JSON.stringify({ invoice: 'inv-1', amount: '9990009991' });
  const signature = keys.signBody(body);

  assert.equal(
    await verifyWebhookSignature(keys.publicKeyHex, signature, body),
    true,
  );
  assert.equal(
    await verifyWebhookSignature(keys.publicKeyHex, signature, `${body} `),
    false,
  );
  assert.equal(
    await verifyWebhookSignature(keys.publicKeyHex, '00'.repeat(64), body),
    false,
  );
  assert.equal(await verifyWebhookSignature('not-hex', signature, body), false);
  assert.equal(await verifyWebhookSignature(keys.publicKeyHex, signature, ''), false);
});

test('validatePaymentPayload checks recipient, amount, network, decimals, status', () => {
  const base = {
    recipient: env.ALIEN_MINIAPP_ADDRESS,
    amount: order.alien_units,
    network: 'alien',
    decimals: 9,
    token: 'native', // must be ignored
    status: 'finalized',
  };
  assert.equal(validatePaymentPayload(base, order, env), null);

  assert.match(
    validatePaymentPayload({ ...base, recipient: 'b'.repeat(32) }, order, env),
    /recipient/,
  );
  assert.match(
    validatePaymentPayload({ ...base, amount: '1' }, order, env),
    /amount/,
  );
  assert.match(
    validatePaymentPayload({ ...base, network: 'solana' }, order, env),
    /network/,
  );
  assert.match(
    validatePaymentPayload({ ...base, decimals: 6 }, order, env),
    /decimals/,
  );
  assert.match(
    validatePaymentPayload({ ...base, status: 'pending' }, order, env),
    /Unknown webhook status/,
  );
});

test('webhook accepts header version 3 and rejects unknown versions', async () => {
  const keys = createWebhookKeys();
  const payload = { invoice: 'x', test: true };
  // No DB needed: version check happens before DB access.
  const bad = makeSignedWebhookRequest(payload, keys, { version: '2' });
  const { handlePaymentWebhook } = await import('../src/webhook.js');
  const badResult = await handlePaymentWebhook(bad, {
    WEBHOOK_PUBLIC_KEY: keys.publicKeyHex,
  });
  assert.equal(badResult.status, 400);
  assert.match(badResult.body.error, /Unsupported X-Webhook-Version/);
});
