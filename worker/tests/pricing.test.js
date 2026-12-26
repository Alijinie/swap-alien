import test from 'node:test';
import assert from 'node:assert/strict';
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
  usdUnitsForAlienUnits,
  usdUnitsForSolLamports,
} from '../src/pricing.js';
import { getLimits } from '../src/config.js';

const limits = getLimits({});
const SOL_PRICE_200_USD = 200_000_000n; // $200.00 / SOL

test('$1.00 requires 9.990009991 ALIEN and converts to 0.005 SOL at $200/SOL', () => {
  const alien = alienUnitsForUsdUnits(1_000_000n);
  assert.equal(alien, 9_990_009_991n);
  assert.equal(usdUnitsForAlienUnits(alien), 1_000_000n);
  assert.equal(formatAlienUnits(alien), '9.990009991');
  assert.equal(usdUnitsForAlienUnits(9_990_009_990n), 999_999n);
  assert.equal(formatUsdUnits(1_000_000n), '1');

  const lamports = solLamportsForUsdUnits(1_000_000n, SOL_PRICE_200_USD);
  assert.equal(lamports, 5_000_000n); // 0.005 SOL
  assert.equal(formatSolLamports(lamports), '0.005');
  assert.equal(usdUnitsForSolLamports(lamports, SOL_PRICE_200_USD), 1_000_000n);
});

test('quoteOrder from usdUnits returns exact ALIEN and SOL amounts', () => {
  const quote = quoteOrder({ usdUnits: '1000000' }, limits, SOL_PRICE_200_USD);
  assert.equal(quote.alienUnits, 9_990_009_991n);
  assert.equal(quote.usdUnits, 1_000_000n);
  assert.equal(quote.solLamports, 5_000_000n);
  assert.equal(quote.solUsdMicros, SOL_PRICE_200_USD);
});

test('quoteOrder from solLamports quotes USD and ALIEN accurately', () => {
  const quote = quoteOrder({ solLamports: '2500000' }, limits, SOL_PRICE_200_USD); // 0.0025 SOL = $0.50
  assert.equal(quote.usdUnits, 500_000n);
  assert.equal(quote.solLamports, 2_500_000n);
  assert.equal(quote.alienUnits, 4_995_004_996n);
});

test('quoteOrder from alienUnits floors USD and SOL output', () => {
  const quote = quoteOrder({ alienUnits: '1000000000' }, limits, SOL_PRICE_200_USD); // 1 ALIEN
  assert.equal(quote.usdUnits, 100_100n); // $0.1001
  assert.equal(quote.solLamports, 500_500n); // 0.0005005 SOL
  assert.equal(formatUsdUnits(quote.usdUnits), '0.1001');
  assert.equal(formatSolLamports(quote.solLamports), '0.0005005');
});

test('quoteOrder enforces transaction cap and minimum payout in USD equivalent', () => {
  assert.throws(
    () => quoteOrder({ usdUnits: '1000001' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'tx_cap',
  );
  assert.throws(
    () => quoteOrder({ usdUnits: '9999' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'min_amount',
  );
  assert.throws(
    () => quoteOrder({ solLamports: '5000001' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'tx_cap',
  );
  // $0.01 exactly is allowed
  const minQuote = quoteOrder({ usdUnits: '10000' }, limits, SOL_PRICE_200_USD);
  assert.equal(minQuote.usdUnits, 10_000n);
  assert.equal(minQuote.alienUnits, 99_900_100n);
  assert.equal(minQuote.solLamports, 50_000n);
});

test('quoteOrder requires exactly one side and positive integer units', () => {
  assert.throws(
    () => quoteOrder({}, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'invalid_request',
  );
  assert.throws(
    () => quoteOrder({ usdUnits: '1', alienUnits: '1' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'invalid_request',
  );
  assert.throws(
    () => quoteOrder({ solLamports: '1', usdUnits: '1' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'invalid_request',
  );
  assert.throws(
    () => quoteOrder({ usdUnits: '0' }, limits, SOL_PRICE_200_USD),
    (error) => error instanceof QuoteError && error.code === 'invalid_amount',
  );
  assert.throws(() => quoteOrder({ solLamports: '1.5' }, limits, SOL_PRICE_200_USD));
  assert.throws(() => quoteOrder({ usdUnits: '-5' }, limits, SOL_PRICE_200_USD));
});

test('limits support new USD vars and fallback to legacy USDC vars', () => {
  const customNew = getLimits({
    MAX_USD_UNITS_PER_TX: '5000000',
    MAX_USD_UNITS_PER_USER: '2000000',
  });
  assert.equal(customNew.maxTxUnits, 2_000_000n);

  const customLegacy = getLimits({
    MAX_USDC_UNITS_PER_TX: '500000',
    MAX_USDC_UNITS_PER_USER: '800000',
  });
  assert.equal(customLegacy.maxTxUnits, 500_000n);
  assert.equal(customLegacy.maxUserUnits, 800_000n);
});

test('isPriceWithinTolerance enforces 2% slippage bound', () => {
  assert.equal(isPriceWithinTolerance(200_000_000n, 204_000_000n), true);
  assert.equal(isPriceWithinTolerance(200_000_000n, 196_000_000n), true);
  assert.equal(isPriceWithinTolerance(200_000_000n, 204_000_001n), false);
  assert.equal(isPriceWithinTolerance(200_000_000n, 195_999_999n), false);
});

test('publicRate exposes USD and SOL rate fields', () => {
  assert.deepEqual(
    publicRate({
      solUsdMicros: SOL_PRICE_200_USD,
      solUsdDisplay: '200.00',
      source: 'coinbase',
      updatedAt: 1234,
    }),
    {
      usdPerAlien: '0.1001',
      usdUnitsPerAlien: '100100',
      solUsdMicros: '200000000',
      solUsdDisplay: '200.00',
      solPerAlien: '0.0005005',
      priceSource: 'coinbase',
      priceUpdatedAt: 1234,
      alienDecimals: 9,
      usdDecimals: 6,
      solDecimals: 9,
    },
  );
});
