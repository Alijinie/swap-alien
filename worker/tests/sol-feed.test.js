import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatUsdMicros,
  getSolUsdPrice,
  parseUsdPriceToMicros,
  resetSolPriceCache,
} from '../src/price-feed.js';
import { deriveWsolAta } from '../src/solana.js';
import { DEFAULT_TREASURY_OWNER } from '../src/config.js';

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

test('deriveWsolAta returns deterministic ATA for default treasury owner', () => {
  assert.equal(
    DEFAULT_TREASURY_OWNER,
    'FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb',
  );
  const ata1 = deriveWsolAta(DEFAULT_TREASURY_OWNER);
  const ata2 = deriveWsolAta(DEFAULT_TREASURY_OWNER);
  assert.equal(ata1, ata2);
  assert.notEqual(ata1, DEFAULT_TREASURY_OWNER);
});
