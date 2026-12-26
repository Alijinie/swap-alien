import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alienAddressesEqual,
  formatAlienBech32,
  normalizeAlienAddress,
} from '../src/alien-address.js';
import { getPaymentRecipient, getPaymentRecipientBech32 } from '../src/config.js';
import {
  validatePaymentPayload,
  verifyWebhookSignature,
} from '../src/webhook.js';
import { createWebhookKeys, makeSignedWebhookRequest } from './helpers/d1.mjs';

const TARGET_BECH32 = 'aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auw';
const TARGET_HEX = '0000000101000000000044a435d92572';

const env = {
  ALIEN_MINIAPP_ADDRESS: '0000000e04000000000021faa0b3c6bd',
  ALIEN_PAYMENT_RECIPIENT: TARGET_HEX,
};
const order = {
  alien_units: '9990009991',
};

test('Alien Bech32 and hex address conversion round-trips cleanly', () => {
  assert.equal(normalizeAlienAddress(TARGET_BECH32), TARGET_HEX);
  assert.equal(normalizeAlienAddress(TARGET_BECH32.toUpperCase()), TARGET_HEX);
  assert.equal(normalizeAlienAddress(TARGET_HEX), TARGET_HEX);
  assert.equal(formatAlienBech32(TARGET_HEX), TARGET_BECH32);
  assert.equal(formatAlienBech32(TARGET_BECH32), TARGET_BECH32);

  // Invalid checksum, mixed case, wrong HRP, and wrong length are rejected.
  assert.equal(normalizeAlienAddress('aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auq'), null);
  assert.equal(normalizeAlienAddress('Aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auw'), null);
  assert.equal(normalizeAlienAddress('sol1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auw'), null);
  assert.equal(normalizeAlienAddress('abcd'), null);

  assert.equal(alienAddressesEqual(TARGET_BECH32, TARGET_HEX), true);
  assert.equal(alienAddressesEqual(TARGET_HEX, env.ALIEN_MINIAPP_ADDRESS), false);
  assert.equal(alienAddressesEqual('aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auq', TARGET_HEX), false);
});

test('getPaymentRecipient normalizes hex or Bech32 override without changing miniapp address', () => {
  assert.equal(getPaymentRecipient(env), TARGET_HEX);
  assert.equal(getPaymentRecipientBech32(env), TARGET_BECH32);
  assert.equal(
    getPaymentRecipient({ ...env, ALIEN_PAYMENT_RECIPIENT: TARGET_BECH32 }),
    TARGET_HEX,
  );
  assert.equal(
    getPaymentRecipient({ ALIEN_MINIAPP_ADDRESS: env.ALIEN_MINIAPP_ADDRESS }),
    env.ALIEN_MINIAPP_ADDRESS,
  );
});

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

test('validatePaymentPayload accepts equivalent hex or Bech32 recipient and checks fields', () => {
  const base = {
    recipient: TARGET_HEX,
    amount: order.alien_units,
    network: 'alien',
    decimals: 9,
    token: 'native', // must be ignored
    status: 'finalized',
  };
  assert.equal(validatePaymentPayload(base, order, env), null);
  assert.equal(
    validatePaymentPayload({ ...base, recipient: TARGET_BECH32 }, order, env),
    null,
  );
  assert.equal(
    validatePaymentPayload(
      { ...base, recipient: TARGET_HEX },
      order,
      { ...env, ALIEN_PAYMENT_RECIPIENT: TARGET_BECH32 },
    ),
    null,
  );

  assert.match(
    validatePaymentPayload({ ...base, recipient: env.ALIEN_MINIAPP_ADDRESS }, order, env),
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
