import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QuoteError,
  alienUnitsForUsdcUnits,
  formatAlienUnits,
  formatUsdcUnits,
  publicRate,
  quoteOrder,
  usdcUnitsForAlienUnits,
} from '../src/pricing.js';
import { getLimits } from '../src/config.js';

const limits = getLimits({});

test('1 USDC requires 9.990009991 ALIEN and rounds down the other way', () => {
  const alien = alienUnitsForUsdcUnits(1_000_000n);
  assert.equal(alien, 9_990_009_991n);
  assert.equal(usdcUnitsForAlienUnits(alien), 1_000_000n);
  assert.equal(formatAlienUnits(alien), '9.990009991');
  assert.equal(usdcUnitsForAlienUnits(9_990_009_990n), 999_999n);
  assert.equal(formatUsdcUnits(1_000_000n), '1');
});

test('quoteOrder from usdcUnits returns exact ALIEN amount', () => {
  const quote = quoteOrder({ usdcUnits: '1000000' }, limits);
  assert.equal(quote.alienUnits, 9_990_009_991n);
  assert.equal(quote.usdcUnits, 1_000_000n);
});

test('quoteOrder from alienUnits floors usdc output', () => {
  const quote = quoteOrder({ alienUnits: '1000000000' }, limits); // 1 ALIEN
  assert.equal(quote.usdcUnits, 100_100n); // 0.1001 USDC
  assert.equal(formatUsdcUnits(quote.usdcUnits), '0.1001');
});

test('quoteOrder enforces transaction cap and minimum payout', () => {
  assert.throws(
    () => quoteOrder({ usdcUnits: '1000001' }, limits),
    (error) => error instanceof QuoteError && error.code === 'tx_cap',
  );
  assert.throws(
    () => quoteOrder({ usdcUnits: '9999' }, limits),
    (error) => error instanceof QuoteError && error.code === 'min_amount',
  );
  // 0.01 USDC exactly is allowed
  const minQuote = quoteOrder({ usdcUnits: '10000' }, limits);
  assert.equal(minQuote.usdcUnits, 10_000n);
  assert.equal(minQuote.alienUnits, 99_900_100n);
});

test('quoteOrder requires exactly one side and positive integer units', () => {
  assert.throws(
    () => quoteOrder({}, limits),
    (error) => error instanceof QuoteError && error.code === 'invalid_request',
  );
  assert.throws(
    () => quoteOrder({ usdcUnits: '1', alienUnits: '1' }, limits),
    (error) => error instanceof QuoteError && error.code === 'invalid_request',
  );
  assert.throws(
    () => quoteOrder({ usdcUnits: '0' }, limits),
    (error) => error instanceof QuoteError && error.code === 'invalid_amount',
  );
  assert.throws(() => quoteOrder({ usdcUnits: '1.5' }, limits));
  assert.throws(() => quoteOrder({ usdcUnits: '-5' }, limits));
});

test('limits tighten transaction cap to user cap', () => {
  const custom = getLimits({
    MAX_USDC_UNITS_PER_TX: '5000000',
    MAX_USDC_UNITS_PER_USER: '2000000',
  });
  assert.equal(custom.maxTxUnits, 2_000_000n);
  const quote = quoteOrder({ usdcUnits: '2000000' }, custom);
  assert.equal(quote.usdcUnits, 2_000_000n);
  assert.throws(
    () => quoteOrder({ usdcUnits: '2000001' }, custom),
    (error) => error instanceof QuoteError && error.code === 'tx_cap',
  );
});

test('publicRate exposes display and base-unit rate', () => {
  assert.deepEqual(publicRate(), {
    usdcPerAlien: '0.1001',
    usdcUnitsPerAlien: '100100',
    alienDecimals: 9,
    usdcDecimals: 6,
  });
});
