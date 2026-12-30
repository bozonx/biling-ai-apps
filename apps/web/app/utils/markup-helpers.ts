export interface MarkupTierApi {
  fromCostNanos: string;
  multiplierBps: number;
}

export interface MarkupTierFormRow {
  fromCostUsd: string;
  multiplier: string;
}

const MAX_INT64 = 9223372036854775807n;

function parseScaledDecimal(
  raw: string | number,
  scale: number,
): string | null {
  const normalized = String(raw).trim().replace(",", ".");
  if (!normalized || normalized.startsWith("-")) return null;
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(normalized);
  if (!match) return null;
  const intPart = match[1]!;
  const fracPart = match[2] ?? "";
  if (fracPart.length > scale) return null;
  const paddedFrac = fracPart.padEnd(scale, "0");
  const combined = BigInt(intPart) * 10n ** BigInt(scale) + BigInt(paddedFrac);
  if (combined > MAX_INT64) return null;
  return combined.toString();
}

function formatScaledInteger(
  raw: string | number | null | undefined,
  scale: number,
): string {
  if (raw === null || raw === undefined || raw === "") return "0";
  let value: bigint;
  try {
    value = BigInt(String(raw).trim());
  } catch {
    return "0";
  }
  if (value <= 0n) return "0";
  const divisor = 10n ** BigInt(scale);
  const intPart = value / divisor;
  const fracPart = value % divisor;
  if (fracPart === 0n) return intPart.toString();
  const fracStr = fracPart.toString().padStart(scale, "0").replace(/0+$/, "");
  return `${intPart.toString()}.${fracStr}`;
}

/** Parses a non-negative USD decimal string (up to 9 decimals) into an exact nano-USD integer string. */
export function usdToNanosString(usd: string): string | null {
  return parseScaledDecimal(usd, 9);
}

/** Converts an integer nano-USD string into a clean decimal USD string without trailing zeros. */
export function nanosToUsdInput(nanos: string | number): string {
  return formatScaledInteger(nanos, 9);
}

/** Parses a non-negative credits decimal string (up to 3 decimals) into an exact milli-credits integer string. */
export function creditsToMilliString(credits: string | number): string | null {
  return parseScaledDecimal(credits, 3);
}

/** Converts an integer milli-credits string into a clean decimal credits string without trailing zeros. */
export function milliToCreditsInput(
  milli: string | number | null | undefined,
): string {
  return formatScaledInteger(milli, 3);
}

function formatMultiplier(bps: number): string {
  const mult = bps / 10000;
  return String(Number(mult.toFixed(4)));
}

function formatMarkupPercent(multiplier: number): string {
  const pct = Math.round((multiplier - 1) * 1000) / 10;
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

/** Converts API markup tiers into editable form rows with sensible defaults. */
export function tiersApiToFormRows(tiers: unknown): MarkupTierFormRow[] {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return [{ fromCostUsd: "0", multiplier: "1.5" }];
  }
  const rows: MarkupTierFormRow[] = [];
  for (const item of tiers) {
    if (!item || typeof item !== "object") continue;
    const tier = item as Record<string, unknown>;
    if (
      tier.fromCostNanos === undefined ||
      typeof tier.multiplierBps !== "number"
    ) {
      continue;
    }
    rows.push({
      fromCostUsd: nanosToUsdInput(String(tier.fromCostNanos)),
      multiplier: formatMultiplier(tier.multiplierBps),
    });
  }
  if (rows.length === 0) {
    return [{ fromCostUsd: "0", multiplier: "1.5" }];
  }
  return rows;
}

export type MarkupTierErrorCode =
  | "emptyTiers"
  | "invalidCost"
  | "firstTierMustBeZero"
  | "thresholdsMustAscend"
  | "invalidMultiplier";

/** Validates and converts editable form rows into the strict API tiers payload. */
export function tiersFormRowsToApi(rows: MarkupTierFormRow[]): {
  tiers?: MarkupTierApi[];
  errorCode?: MarkupTierErrorCode;
} {
  if (!rows.length) {
    return { errorCode: "emptyTiers" };
  }

  const parsed: MarkupTierApi[] = [];
  let prevCost = -1n;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const costStr = usdToNanosString(row.fromCostUsd);
    if (costStr === null) {
      return { errorCode: "invalidCost" };
    }
    const cost = BigInt(costStr);
    if (i === 0 && cost !== 0n) {
      return { errorCode: "firstTierMustBeZero" };
    }
    if (i > 0 && cost <= prevCost) {
      return { errorCode: "thresholdsMustAscend" };
    }
    prevCost = cost;

    const rawMult = String(row.multiplier).trim().replace(",", ".");
    if (!rawMult || !/^[0-9]+(?:\.[0-9]+)?$/.test(rawMult)) {
      return { errorCode: "invalidMultiplier" };
    }
    const mult = Number(rawMult);
    if (!Number.isFinite(mult) || mult < 1 || mult > 100) {
      return { errorCode: "invalidMultiplier" };
    }
    const multiplierBps = Math.round(mult * 10000);
    if (multiplierBps < 10000 || multiplierBps > 1000000) {
      return { errorCode: "invalidMultiplier" };
    }
    parsed.push({ fromCostNanos: costStr, multiplierBps });
  }

  return { tiers: parsed };
}

/** Formats markup tiers for display without exposing raw JSON. */
export function formatMarkupTierSummary(
  tiers: unknown,
  fromLabel: string,
): string {
  if (!Array.isArray(tiers) || tiers.length === 0) return "—";
  const validTiers = tiers.filter(
    (t): t is Record<string, unknown> => Boolean(t) && typeof t === "object",
  );
  if (validTiers.length === 0) return "—";

  if (
    validTiers.length === 1 &&
    String(validTiers[0]!.fromCostNanos ?? "0") === "0" &&
    typeof validTiers[0]!.multiplierBps === "number"
  ) {
    const mult = validTiers[0]!.multiplierBps / 10000;
    const multStr = Number(mult.toFixed(4));
    return `×${multStr} (${formatMarkupPercent(mult)})`;
  }

  return validTiers
    .map((tier) => {
      if (typeof tier.multiplierBps === "number") {
        const mult = tier.multiplierBps / 10000;
        const multStr = Number(mult.toFixed(4));
        const pctStr = formatMarkupPercent(mult);
        if (tier.fromCostNanos !== undefined) {
          const usd = nanosToUsdInput(String(tier.fromCostNanos));
          return `${fromLabel} $${usd} → ×${multStr} (${pctStr})`;
        }
        return `×${multStr} (${pctStr})`;
      }
      const mult = tier.multiplier ?? tier.rate ?? "";
      return mult !== "" ? `×${String(mult)}` : "—";
    })
    .join(", ");
}

/** Calculates margin percentage from revenue and margin in nano-USD. */
export function calcMarginPercent(
  valueNanos: number,
  marginNanos: number,
): number | null {
  if (!Number.isFinite(valueNanos) || valueNanos <= 0) return null;
  if (!Number.isFinite(marginNanos)) return null;
  return (marginNanos / valueNanos) * 100;
}
