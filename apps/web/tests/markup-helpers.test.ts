import { describe, expect, test } from "vitest";
import {
  calcMarginPercent,
  creditsToMilliString,
  formatMarkupTierSummary,
  milliToCreditsInput,
  nanosToUsdInput,
  tiersApiToFormRows,
  tiersFormRowsToApi,
  usdToNanosString,
} from "../app/utils/markup-helpers";

describe("markup helpers", () => {
  test("converts USD decimal strings to exact nano-USD integer strings and back", () => {
    expect(usdToNanosString("0")).toBe("0");
    expect(usdToNanosString("0.05")).toBe("50000000");
    expect(usdToNanosString("0.07")).toBe("70000000");
    expect(usdToNanosString("0,000001")).toBe("1000");
    expect(usdToNanosString("1.23456789")).toBe("1234567890");
    expect(usdToNanosString("-1")).toBeNull();
    expect(usdToNanosString("0.0000000001")).toBeNull();
    expect(usdToNanosString("abc")).toBeNull();

    expect(nanosToUsdInput("0")).toBe("0");
    expect(nanosToUsdInput("50000000")).toBe("0.05");
    expect(nanosToUsdInput("1000")).toBe("0.000001");
    expect(nanosToUsdInput("1234567890")).toBe("1.23456789");
  });

  test("converts credits to exact milli-credits and back", () => {
    expect(creditsToMilliString("0")).toBe("0");
    expect(creditsToMilliString("0.5")).toBe("500");
    expect(creditsToMilliString("12.345")).toBe("12345");
    expect(creditsToMilliString("1,25")).toBe("1250");
    expect(creditsToMilliString("-0.5")).toBeNull();
    expect(creditsToMilliString("1.2345")).toBeNull();

    expect(milliToCreditsInput("0")).toBe("0");
    expect(milliToCreditsInput(null)).toBe("0");
    expect(milliToCreditsInput("500")).toBe("0.5");
    expect(milliToCreditsInput("1250")).toBe("1.25");
    expect(milliToCreditsInput("12345")).toBe("12.345");
  });

  test("converts API tiers to form rows and defaults cleanly", () => {
    expect(tiersApiToFormRows([])).toEqual([
      { fromCostUsd: "0", multiplier: "1.5" },
    ]);
    expect(
      tiersApiToFormRows([
        { fromCostNanos: "0", multiplierBps: 15000 },
        { fromCostNanos: "50000000", multiplierBps: 13500 },
      ]),
    ).toEqual([
      { fromCostUsd: "0", multiplier: "1.5" },
      { fromCostUsd: "0.05", multiplier: "1.35" },
    ]);
  });

  test("validates and converts form rows to API tiers payload", () => {
    expect(
      tiersFormRowsToApi([
        { fromCostUsd: "0", multiplier: "1.5" },
        { fromCostUsd: "0.05", multiplier: "1.35" },
      ]),
    ).toEqual({
      tiers: [
        { fromCostNanos: "0", multiplierBps: 15000 },
        { fromCostNanos: "50000000", multiplierBps: 13500 },
      ],
    });

    expect(tiersFormRowsToApi([]).errorCode).toBe("emptyTiers");
    expect(
      tiersFormRowsToApi([{ fromCostUsd: "0.01", multiplier: "1.5" }])
        .errorCode,
    ).toBe("firstTierMustBeZero");
    expect(
      tiersFormRowsToApi([
        { fromCostUsd: "0", multiplier: "1.5" },
        { fromCostUsd: "0", multiplier: "1.35" },
      ]).errorCode,
    ).toBe("thresholdsMustAscend");
    expect(
      tiersFormRowsToApi([{ fromCostUsd: "0", multiplier: "0.9" }]).errorCode,
    ).toBe("invalidMultiplier");
  });

  test("formats markup tier summaries without JSON", () => {
    expect(formatMarkupTierSummary([], "from")).toBe("—");
    expect(
      formatMarkupTierSummary(
        [{ fromCostNanos: "0", multiplierBps: 15000 }],
        "from",
      ),
    ).toBe("×1.5 (+50%)");
    expect(
      formatMarkupTierSummary(
        [
          { fromCostNanos: "0", multiplierBps: 15000 },
          { fromCostNanos: "50000000", multiplierBps: 13500 },
        ],
        "от",
      ),
    ).toBe("от $0 → ×1.5 (+50%), от $0.05 → ×1.35 (+35%)");
  });

  test("calculates margin percentage safely", () => {
    expect(calcMarginPercent(0, 0)).toBeNull();
    expect(calcMarginPercent(-100, 50)).toBeNull();
    expect(calcMarginPercent(1000, 260)).toBeCloseTo(26, 5);
    expect(calcMarginPercent(1000, -100)).toBeCloseTo(-10, 5);
  });
});
