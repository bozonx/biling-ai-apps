const MILLI = 1000n;

export interface CreditParts {
  sign: "" | "+" | "−";
  whole: string;
  fraction: string;
  separator: string;
}

/** Splits a milli-credit decimal string into formatted integer and fractional parts. */
export function splitCredits(
  milli: string,
  locale: string,
  options?: { signed?: boolean },
): CreditParts {
  const value = BigInt(milli);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = new Intl.NumberFormat(locale).format(abs / MILLI);
  const fraction = (abs % MILLI).toString().padStart(3, "0").replace(/0+$/, "");
  const separator =
    new Intl.NumberFormat(locale)
      .formatToParts(1.1)
      .find((part) => part.type === "decimal")?.value ?? ".";
  let sign: "" | "+" | "−" = "";
  if (negative) sign = "−";
  else if (options?.signed && value > 0n) sign = "+";
  return { sign, whole, fraction, separator };
}

/** Formats a milli-credit decimal string without losing precision. */
export function formatCredits(
  milli: string,
  locale: string,
  options?: { signed?: boolean },
): string {
  const { sign, whole, fraction, separator } = splitCredits(
    milli,
    locale,
    options,
  );
  return `${sign}${whole}${fraction ? separator + fraction : ""}`;
}

/** Converts a numeric value (string, number, or bigint) to BigInt safely. */
function toBigInt(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  const trimmed = value.trim();
  if (/^-?\d+$/.test(trimmed)) return BigInt(trimmed);
  return BigInt(Math.trunc(Number(trimmed)));
}

/** Formats a nano-USD amount as a human-readable USD string with adaptive precision. */
export function formatUsdFromNanos(
  nanos: string | number | bigint,
  locale: string,
  options?: { signed?: boolean },
): string {
  const value = toBigInt(nanos);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const usd = Number(abs) / 1_000_000_000;

  let minDigits = 2;
  let maxDigits = 2;
  if (usd > 0 && usd < 0.01) {
    minDigits = 4;
    maxDigits = 6;
  } else if (usd >= 0.01 && usd < 1) {
    minDigits = 2;
    maxDigits = 4;
  }

  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  }).format(usd);

  let sign = "";
  if (negative) sign = "−";
  else if (options?.signed && value > 0n) sign = "+";

  return `${sign}$${formatted}`;
}

/** Formats a raw integer value (milli-credits or nano-USD) with locale grouping for tooltips. */
export function formatRawUnits(
  raw: string | number | bigint,
  locale: string,
): string {
  return new Intl.NumberFormat(locale).format(toBigInt(raw));
}

/** Available = balance - held, floored at zero. */
export function availableMilli(balance: string, held: string): string {
  const value = BigInt(balance) - BigInt(held);
  return (value > 0n ? value : 0n).toString();
}
