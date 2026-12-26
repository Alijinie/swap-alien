import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import {
  formatUsdMicros,
  getSolUsdPrice,
  parseUsdPriceToMicros,
  resetSolPriceCache,
} from '../src/price-feed.js';
import {
  MIN_PAYOUT_FEE_BUFFER_LAMPORTS,
  estimatePayoutFeeLamports,
} from '../src/config.js';
import { buildSignedPayoutTransaction } from '../src/solana.js';

test('parseUsdPriceToMicros enforces sanity bounds and decimal precision', () => {
  assert.equal(parseUsdPriceToMicros('185.42'), 185_420_000n);
  assert.equal(parseUsdPriceToMicros('185.4212349'), 185_421_234n);
  assert.equal(formatUsdMicros(185_420_000n), '185.42');
  assert.equal(parseUsdPriceToMicros('0.50'), null);
  assert.equal(parseUsdPriceToMicros('250000'), null);
  assert.equal(parseUsdPriceToMicros('not-a-number'), null);
});

test('getSolUsdPrice falls back across providers and caches results', async () => {
  resetSolPriceCache();
  let calls = 0;
  const fakeFetch = async (url) => {
    calls += 1;
    if (url.includes('coinbase')) {
      return new Response('rate limited', { status: 429 });
    }
    if (url.includes('kraken')) {
      return new Response(
        JSON.stringify({ result: { SOLUSD: { c: ['192.3500', '1.0'] } } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error('unexpected provider');
  };

  const first = await getSolUsdPrice({}, { fetchImpl: fakeFetch, now: 10_000 });
  assert.equal(first.solUsdMicros, 192_350_000n);
  assert.equal(first.solUsdDisplay, '192.35');
  assert.equal(first.source, 'kraken');
  assert.equal(calls, 2);

  // Within 30s TTL: served from cache without calling fetch.
  const cached = await getSolUsdPrice({}, { fetchImpl: fakeFetch, now: 20_000 });
  assert.equal(cached.solUsdMicros, 192_350_000n);
  assert.equal(calls, 2);
});

test('estimatePayoutFeeLamports reserves safe minimum and scales with priority fee', () => {
  assert.equal(estimatePayoutFeeLamports(0), MIN_PAYOUT_FEE_BUFFER_LAMPORTS);
  assert.equal(estimatePayoutFeeLamports(2_000), MIN_PAYOUT_FEE_BUFFER_LAMPORTS);
  assert.equal(estimatePayoutFeeLamports(1_000_000), 205_000n);
});

test('buildSignedPayoutTransaction builds a single direct native SOL transfer', async () => {
  const sender = Keypair.generate();
  const recipient = Keypair.generate();
  const secretBase64 = Buffer.from(sender.secretKey).toString('base64');

  const txInfo = await buildSignedPayoutTransaction(
    {
      DELEGATE_SECRET_KEY: secretBase64,
      PRIORITY_FEE_MICROLAMPORTS: '0',
    },
    {
      recipientOwner: recipient.publicKey.toBase58(),
      amountLamports: 1_250_000n,
      blockhashInfo: {
        blockhash: '11111111111111111111111111111111',
        lastValidBlockHeight: 12345,
      },
    },
  );

  assert.equal(txInfo.sourceWallet, sender.publicKey.toBase58());
  assert.equal(txInfo.recipientOwner, recipient.publicKey.toBase58());
  assert.equal(txInfo.amountLamports, '1250000');

  const parsed = Transaction.from(Buffer.from(txInfo.rawBase64, 'base64'));
  assert.equal(parsed.verifySignatures(), true);
  assert.equal(parsed.instructions.length, 1);
  assert.equal(
    parsed.instructions[0].programId.equals(SystemProgram.programId),
    true,
  );
});
