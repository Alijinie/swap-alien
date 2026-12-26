import {
  ALIEN_DECIMALS,
  ALIEN_UNIT,
  PRICE_USDC_UNITS_PER_ALIEN_UNIT,
  USDC_DECIMALS,
  USDC_PER_ALIEN_DISPLAY,
  USDC_UNIT,
} from './config.js';

export function toBigIntUnits(value, label = 'amount') {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new Error(`${label} must not be negative`);
    return value;
  }
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} must be a non-negative integer string`);
  }
  return BigInt(raw);
}

/** USDC base units paid for a given amount of ALIEN base units (rounds down). */
export function usdcUnitsForAlienUnits(alienUnits) {
  const units = toBigIntUnits(alienUnits, 'alienUnits');
  if (units <= 0n) return 0n;
  return (units * PRICE_USDC_UNITS_PER_ALIEN_UNIT) / ALIEN_UNIT;
}

/** Minimum ALIEN base units needed to receive exactly `usdcUnits` USDC base units. */
export function alienUnitsForUsdcUnits(usdcUnits) {
  const units = toBigIntUnits(usdcUnits, 'usdcUnits');
  if (units <= 0n) return 0n;
  return (
    (units * ALIEN_UNIT + PRICE_USDC_UNITS_PER_ALIEN_UNIT - 1n) /
    PRICE_USDC_UNITS_PER_ALIEN_UNIT
  );
}

/**
 * Validates an order quote from either a USDC target or an ALIEN amount.
 * Enforces: minimum payout, per-transaction cap, and positive amounts.
 */
export function quoteOrder({ alienUnits, usdcUnits }, limits) {
  const hasAlien = alienUnits !== undefined && alienUnits !== null && alienUnits !== '';
  const hasUsdc = usdcUnits !== undefined && usdcUnits !== null && usdcUnits !== '';
  if (hasAlien === hasUsdc) {
    throw new QuoteError(
      'Provide exactly one of usdcUnits or alienUnits.',
      'invalid_request',
    );
  }

  let alienUnitsValue;
  let usdcUnitsValue;

  if (hasUsdc) {
    usdcUnitsValue = toBigIntUnits(usdcUnits, 'usdcUnits');
    if (usdcUnitsValue <= 0n) {
      throw new QuoteError('Amount must be greater than zero.', 'invalid_amount');
    }
    if (usdcUnitsValue > limits.maxTxUnits) {
      throw new QuoteError(
        `Maximum payout is ${formatUsdcUnits(limits.maxTxUnits)} USDC per transaction.`,
        'tx_cap',
      );
    }
    if (usdcUnitsValue < limits.minPayoutUnits) {
      throw new QuoteError(
        `Minimum payout is ${formatUsdcUnits(limits.minPayoutUnits)} USDC.`,
        'min_amount',
      );
    }
    alienUnitsValue = alienUnitsForUsdcUnits(usdcUnitsValue);
    const check = usdcUnitsForAlienUnits(alienUnitsValue);
    if (check !== usdcUnitsValue) {
      throw new QuoteError('Unable to quote this amount exactly.', 'rounding');
    }
  } else {
    alienUnitsValue = toBigIntUnits(alienUnits, 'alienUnits');
    if (alienUnitsValue <= 0n) {
      throw new QuoteError('Amount must be greater than zero.', 'invalid_amount');
    }
    usdcUnitsValue = usdcUnitsForAlienUnits(alienUnitsValue);
    if (usdcUnitsValue < limits.minPayoutUnits) {
      throw new QuoteError(
        `Minimum payout is ${formatUsdcUnits(limits.minPayoutUnits)} USDC.`,
        'min_amount',
      );
    }
    if (usdcUnitsValue > limits.maxTxUnits) {
      throw new QuoteError(
        `Maximum payout is ${formatUsdcUnits(limits.maxTxUnits)} USDC per transaction.`,
        'tx_cap',
      );
    }
  }

  return { alienUnits: alienUnitsValue, usdcUnits: usdcUnitsValue };
}

export class QuoteError extends Error {
  constructor(message, code = 'quote_error') {
    super(message);
    this.name = 'QuoteError';
    this.code = code;
  }
}

export function formatUnits(raw, decimals) {
  let value;
  try {
    value = BigInt(raw);
  } catch {
    return String(raw);
  }
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = abs % base;
  if (fraction === 0n) return `${negative ? '-' : ''}${whole}`;
  const digits = fraction
    .toString()
    .padStart(decimals, '0')
    .replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}.${digits}`;
}

export function formatUsdcUnits(units) {
  return formatUnits(units, USDC_DECIMALS);
}

export function formatAlienUnits(units) {
  return formatUnits(units, ALIEN_DECIMALS);
}

export function publicRate() {
  return {
    usdcPerAlien: USDC_PER_ALIEN_DISPLAY,
    usdcUnitsPerAlien: PRICE_USDC_UNITS_PER_ALIEN_UNIT.toString(),
    alienDecimals: ALIEN_DECIMALS,
    usdcDecimals: USDC_DECIMALS,
  };
}

export const UNIT_CONSTANTS = Object.freeze({
  ALIEN_UNIT,
  USDC_UNIT,
});
