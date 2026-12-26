export const ALIEN_DECIMALS = 9;
export const USDC_DECIMALS = 6;
export const ALIEN_UNIT = 10n ** BigInt(ALIEN_DECIMALS);
export const USDC_UNIT = 10n ** BigInt(USDC_DECIMALS);

/**
 * Price: 0.1001 USDC per 1 ALIEN.
 * In base units: 100100 USDC units per 1_000_000_000 ALIEN units.
 */
export const PRICE_USDC_UNITS_PER_ALIEN_UNIT = 100100n;
export const PRICE_ALIEN_UNIT_DENOMINATOR = ALIEN_UNIT;

export function usdcUnitsForAlienUnits(alienUnits: bigint): bigint {
  if (alienUnits <= 0n) return 0n;
  return (
    (alienUnits * PRICE_USDC_UNITS_PER_ALIEN_UNIT) /
    PRICE_ALIEN_UNIT_DENOMINATOR
  );
}

/** Minimum ALIEN base units that yields exactly `usdcUnits` at 0.1001 USDC/ALIEN. */
export function alienUnitsForUsdcUnits(usdcUnits: bigint): bigint {
  if (usdcUnits <= 0n) return 0n;
  const numerator = usdcUnits * PRICE_ALIEN_UNIT_DENOMINATOR;
  return (
    (numerator + PRICE_USDC_UNITS_PER_ALIEN_UNIT - 1n) /
    PRICE_USDC_UNITS_PER_ALIEN_UNIT
  );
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

export function formatUsdc(raw: string | bigint): string {
  return formatUnits(raw, USDC_DECIMALS, {
    minFractionDigits: 2,
    maxFractionDigits: 6,
  });
}

export function formatAlien(raw: string | bigint): string {
  return formatUnits(raw, ALIEN_DECIMALS, {
    minFractionDigits: 0,
    maxFractionDigits: 9,
  });
}

export function formatUsdcAmount(raw: string | bigint): string {
  return `$${formatUsdc(raw)}`;
}

export function formatAlienAmount(raw: string | bigint): string {
  return `${formatAlien(raw)} ALIEN`;
}
