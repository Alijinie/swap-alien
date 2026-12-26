export const ALIEN_DECIMALS = 9;
export const USD_DECIMALS = 6;
export const SOL_DECIMALS = 9;
export const ALIEN_UNIT = 10n ** BigInt(ALIEN_DECIMALS);
export const USD_UNIT = 10n ** BigInt(USD_DECIMALS);
export const SOL_UNIT = 10n ** BigInt(SOL_DECIMALS);

/**
 * Valuation: $0.1001 per 1 ALIEN.
 * In base units: 100100 micro-USD units per 1_000_000_000 ALIEN units.
 */
export const PRICE_USD_UNITS_PER_ALIEN_UNIT = 100100n;
export const PRICE_ALIEN_UNIT_DENOMINATOR = ALIEN_UNIT;

/** Minimum rent-exempt balance for a new empty Solana wallet (0 bytes). */
export const MIN_NEW_ACCOUNT_RENT_LAMPORTS = 890_880n;

export function usdUnitsForAlienUnits(alienUnits: bigint): bigint {
  if (alienUnits <= 0n) return 0n;
  return (
    (alienUnits * PRICE_USD_UNITS_PER_ALIEN_UNIT) /
    PRICE_ALIEN_UNIT_DENOMINATOR
  );
}

/** Minimum ALIEN base units that covers `usdUnits` micro-USD at $0.1001/ALIEN. */
export function alienUnitsForUsdUnits(usdUnits: bigint): bigint {
  if (usdUnits <= 0n) return 0n;
  const numerator = usdUnits * PRICE_ALIEN_UNIT_DENOMINATOR;
  return (
    (numerator + PRICE_USD_UNITS_PER_ALIEN_UNIT - 1n) /
    PRICE_USD_UNITS_PER_ALIEN_UNIT
  );
}

/** SOL lamports equivalent to `usdUnits` micro-USD at `solUsdMicros` (rounds down). */
export function solLamportsForUsdUnits(
  usdUnits: bigint,
  solUsdMicros: bigint,
): bigint {
  if (usdUnits <= 0n || solUsdMicros <= 0n) return 0n;
  return (usdUnits * SOL_UNIT) / solUsdMicros;
}

/** Minimum micro-USD required for `solLamports` at `solUsdMicros` (rounds up). */
export function usdUnitsForSolLamports(
  solLamports: bigint,
  solUsdMicros: bigint,
): bigint {
  if (solLamports <= 0n || solUsdMicros <= 0n) return 0n;
  return (solLamports * solUsdMicros + SOL_UNIT - 1n) / SOL_UNIT;
}

const DECIMAL_PATTERN = /^(?:\d+\.?\d*|\.\d+)$/;

export function parseDecimalToUnits(
  input: string,
  decimals: number,
): bigint | null {
  const value = input.trim();
  if (!value || value.length > 40 || !DECIMAL_PATTERN.test(value)) return null;
  const [whole = "", fraction = ""] = value.split(".");
  if (fraction.length > decimals) return null;
  const padded = fraction.padEnd(decimals, "0");
  try {
    return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(padded || "0");
  } catch {
    return null;
  }
}

export function formatUnits(
  raw: string | bigint,
  decimals: number,
  options: { minFractionDigits?: number; maxFractionDigits?: number } = {},
): string {
  let value: bigint;
  try {
    value = typeof raw === "bigint" ? raw : BigInt(raw);
  } catch {
    return String(raw);
  }

  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = abs % base;
  const maxFractionDigits = Math.min(
    decimals,
    options.maxFractionDigits ?? decimals,
  );
  const minFractionDigits = Math.min(
    maxFractionDigits,
    options.minFractionDigits ?? 0,
  );

  const wholeFormatted = whole.toLocaleString("en-US");
  if (maxFractionDigits === 0) return `${negative ? "-" : ""}${wholeFormatted}`;

  const fullFraction = fraction.toString().padStart(decimals, "0");
  let fractionDigits = fullFraction.slice(0, maxFractionDigits);
  if (minFractionDigits > 0) {
    const trimmed = fractionDigits.replace(/0+$/, "");
    fractionDigits = trimmed.padEnd(minFractionDigits, "0");
  } else {
    fractionDigits = fractionDigits.replace(/0+$/, "");
  }

  const sign = negative ? "-" : "";
  return fractionDigits
    ? `${sign}${wholeFormatted}.${fractionDigits}`
    : `${sign}${wholeFormatted}`;
}

export function formatUsd(raw: string | bigint): string {
  return formatUnits(raw, USD_DECIMALS, {
    minFractionDigits: 2,
    maxFractionDigits: 6,
  });
}

export function formatSolUnits(
  raw: string | bigint,
  maxFractionDigits = 6,
): string {
  return formatUnits(raw, SOL_DECIMALS, {
    minFractionDigits: 0,
    maxFractionDigits,
  });
}

export function formatSolInput(lamports: bigint): string {
  const whole = lamports / SOL_UNIT;
  const fraction = (lamports % SOL_UNIT)
    .toString()
    .padStart(SOL_DECIMALS, "0")
    .slice(0, 9)
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

export function formatAlien(raw: string | bigint): string {
  return formatUnits(raw, ALIEN_DECIMALS, {
    minFractionDigits: 0,
    maxFractionDigits: 9,
  });
}

export function formatUsdAmount(raw: string | bigint): string {
  return `$${formatUsd(raw)}`;
}

export function formatSolAmount(raw: string | bigint): string {
  return `${formatSolUnits(raw)} SOL`;
}

export function formatAlienAmount(raw: string | bigint): string {
  return `${formatAlien(raw)} ALIEN`;
}
