import {
  ALIEN_DECIMALS,
  ALIEN_UNIT,
  MAX_PRICE_DRIFT_PERCENT,
  PRICE_USD_UNITS_PER_ALIEN_UNIT,
  SOL_DECIMALS,
  SOL_UNIT,
  USD_DECIMALS,
  USD_PER_ALIEN_DISPLAY,
  USD_UNIT,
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

/** Micro-USD value for a given amount of ALIEN base units (rounds down). */
export function usdUnitsForAlienUnits(alienUnits) {
  const units = toBigIntUnits(alienUnits, 'alienUnits');
  if (units <= 0n) return 0n;
  return (units * PRICE_USD_UNITS_PER_ALIEN_UNIT) / ALIEN_UNIT;
}

/** Minimum ALIEN base units needed to cover `usdUnits` micro-USD at $0.1001/ALIEN. */
export function alienUnitsForUsdUnits(usdUnits) {
  const units = toBigIntUnits(usdUnits, 'usdUnits');
  if (units <= 0n) return 0n;
  return (
    (units * ALIEN_UNIT + PRICE_USD_UNITS_PER_ALIEN_UNIT - 1n) /
    PRICE_USD_UNITS_PER_ALIEN_UNIT
  );
}

/** SOL lamports equivalent to `usdUnits` micro-USD at `solUsdMicros` (rounds down). */
export function solLamportsForUsdUnits(usdUnits, solUsdMicros) {
  const usd = toBigIntUnits(usdUnits, 'usdUnits');
  const price = toBigIntUnits(solUsdMicros, 'solUsdMicros');
  if (usd <= 0n || price <= 0n) return 0n;
  return (usd * SOL_UNIT) / price;
}

/** Minimum micro-USD required for `solLamports` at `solUsdMicros` (rounds up). */
export function usdUnitsForSolLamports(solLamports, solUsdMicros) {
  const lamports = toBigIntUnits(solLamports, 'solLamports');
  const price = toBigIntUnits(solUsdMicros, 'solUsdMicros');
  if (lamports <= 0n || price <= 0n) return 0n;
  return (lamports * price + SOL_UNIT - 1n) / SOL_UNIT;
}

/** Checks whether current SOL/USD price is within `MAX_PRICE_DRIFT_PERCENT` of quoted price. */
export function isPriceWithinTolerance(quotedSolUsdMicros, currentSolUsdMicros) {
  const quoted = toBigIntUnits(quotedSolUsdMicros, 'quotedSolUsdMicros');
  const current = toBigIntUnits(currentSolUsdMicros, 'currentSolUsdMicros');
  if (quoted <= 0n || current <= 0n) return false;
  const diff = current >= quoted ? current - quoted : quoted - current;
  return diff * 100n <= quoted * MAX_PRICE_DRIFT_PERCENT;
}

/**
 * Validates and quotes an ALIEN → SOL order from exactly one of:
 * `solLamports`, `usdUnits`, or `alienUnits`, given the live `solUsdMicros` price.
 * Enforces USD-equivalent minimum payout and per-transaction cap.
 */
export function quoteOrder({ alienUnits, usdUnits, solLamports }, limits, solUsdMicros) {
  const price = toBigIntUnits(solUsdMicros, 'solUsdMicros');
  if (price <= 0n) {
    throw new QuoteError('Live SOL price is unavailable.', 'price_unavailable');
  }

  const hasAlien = alienUnits !== undefined && alienUnits !== null && alienUnits !== '';
  const hasUsd = usdUnits !== undefined && usdUnits !== null && usdUnits !== '';
  const hasSol = solLamports !== undefined && solLamports !== null && solLamports !== '';
  const providedCount = Number(hasAlien) + Number(hasUsd) + Number(hasSol);

  if (providedCount !== 1) {
    throw new QuoteError(
      'Provide exactly one of solLamports, usdUnits, or alienUnits.',
      'invalid_request',
    );
  }

  let alienUnitsValue;
  let usdUnitsValue;
  let solLamportsValue;

  if (hasSol) {
    solLamportsValue = toBigIntUnits(solLamports, 'solLamports');
    if (solLamportsValue <= 0n) {
      throw new QuoteError('Amount must be greater than zero.', 'invalid_amount');
    }
    usdUnitsValue = usdUnitsForSolLamports(solLamportsValue, price);
    if (usdUnitsValue < limits.minPayoutUnits) {
      throw new QuoteError(
        `Minimum swap is $${formatUsdUnits(limits.minPayoutUnits)} (${formatSolLamports(solLamportsForUsdUnits(limits.minPayoutUnits, price))} SOL).`,
        'min_amount',
      );
    }
    if (usdUnitsValue > limits.maxTxUnits) {
      throw new QuoteError(
        `Maximum swap is $${formatUsdUnits(limits.maxTxUnits)} (${formatSolLamports(solLamportsForUsdUnits(limits.maxTxUnits, price))} SOL) per transaction.`,
        'tx_cap',
      );
    }
    alienUnitsValue = alienUnitsForUsdUnits(usdUnitsValue);
  } else if (hasUsd) {
    usdUnitsValue = toBigIntUnits(usdUnits, 'usdUnits');
    if (usdUnitsValue <= 0n) {
      throw new QuoteError('Amount must be greater than zero.', 'invalid_amount');
    }
    if (usdUnitsValue > limits.maxTxUnits) {
      throw new QuoteError(
        `Maximum swap is $${formatUsdUnits(limits.maxTxUnits)} per transaction.`,
        'tx_cap',
      );
    }
    if (usdUnitsValue < limits.minPayoutUnits) {
      throw new QuoteError(
        `Minimum swap is $${formatUsdUnits(limits.minPayoutUnits)}.`,
        'min_amount',
      );
    }
    alienUnitsValue = alienUnitsForUsdUnits(usdUnitsValue);
    solLamportsValue = solLamportsForUsdUnits(usdUnitsValue, price);
  } else {
    alienUnitsValue = toBigIntUnits(alienUnits, 'alienUnits');
    if (alienUnitsValue <= 0n) {
      throw new QuoteError('Amount must be greater than zero.', 'invalid_amount');
    }
    usdUnitsValue = usdUnitsForAlienUnits(alienUnitsValue);
    if (usdUnitsValue < limits.minPayoutUnits) {
      throw new QuoteError(
        `Minimum swap is $${formatUsdUnits(limits.minPayoutUnits)}.`,
        'min_amount',
      );
    }
    if (usdUnitsValue > limits.maxTxUnits) {
      throw new QuoteError(
        `Maximum swap is $${formatUsdUnits(limits.maxTxUnits)} per transaction.`,
        'tx_cap',
      );
    }
    solLamportsValue = solLamportsForUsdUnits(usdUnitsValue, price);
  }

  if (solLamportsValue <= 0n || alienUnitsValue <= 0n) {
    throw new QuoteError('Amount is too small to quote.', 'min_amount');
  }

  return {
    alienUnits: alienUnitsValue,
    usdUnits: usdUnitsValue,
    solLamports: solLamportsValue,
    solUsdMicros: price,
  };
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

export function formatUsdUnits(units) {
  return formatUnits(units, USD_DECIMALS);
}

export function formatSolLamports(lamports) {
  return formatUnits(lamports, SOL_DECIMALS);
}

export function formatAlienUnits(units) {
  return formatUnits(units, ALIEN_DECIMALS);
}

export function publicRate(priceQuote = null) {
  const solUsdMicros = priceQuote?.solUsdMicros ?? null;
  const solPerAlienLamports =
    solUsdMicros && solUsdMicros > 0n
      ? solLamportsForUsdUnits(PRICE_USD_UNITS_PER_ALIEN_UNIT, solUsdMicros)
      : null;

  return {
    usdPerAlien: USD_PER_ALIEN_DISPLAY,
    usdUnitsPerAlien: PRICE_USD_UNITS_PER_ALIEN_UNIT.toString(),
    solUsdMicros: solUsdMicros ? solUsdMicros.toString() : null,
    solUsdDisplay: priceQuote?.solUsdDisplay ?? null,
    solPerAlien: solPerAlienLamports ? formatSolLamports(solPerAlienLamports) : null,
    priceSource: priceQuote?.source ?? null,
    priceUpdatedAt: priceQuote?.updatedAt ?? null,
    alienDecimals: ALIEN_DECIMALS,
    usdDecimals: USD_DECIMALS,
    solDecimals: SOL_DECIMALS,
  };
}

export const UNIT_CONSTANTS = Object.freeze({
  ALIEN_UNIT,
  USD_UNIT,
  SOL_UNIT,
});
