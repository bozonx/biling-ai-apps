import { accrualBoundary } from "./accrual.js";

export type CalendarLimitWindow = "minute" | "hour" | "day" | "week" | "month";
export type LimitInterval = CalendarLimitWindow | "year";
export type LimitWindow =
  | CalendarLimitWindow
  | {
      type: "calendar" | "subscription" | "session";
      interval: LimitInterval;
      count: number;
    };

export interface LimitRule {
  scope: "account" | "actor";
  window: LimitWindow;
  id?: string;
  resetWith?: string;
  appliesTo?: "all" | "subscription";
  onExhausted?: "block" | "use_purchased";
  period?: { start: Date; end?: Date };
  meter: "credits" | "requests" | "cost_nanos";
  max: string;
  feature?: string;
}

export function resolveLimits(
  sources: readonly LimitRule[][],
  overrides: readonly LimitRule[],
) {
  const result = new Map<string, LimitRule>();
  const key = limitRuleKey;
  for (const rules of sources)
    for (const rule of rules) {
      const previous = result.get(key(rule));
      if (!previous || BigInt(rule.max) > BigInt(previous.max))
        result.set(key(rule), rule);
    }
  for (const rule of overrides) result.set(key(rule), rule);
  return [...result.values()];
}

export function limitRuleKey(rule: LimitRule) {
  const window =
    typeof rule.window === "string"
      ? rule.window
      : [rule.window.type, rule.window.interval, rule.window.count];
  return JSON.stringify([
    rule.scope,
    rule.id ?? window,
    rule.meter,
    rule.feature ?? null,
    rule.appliesTo ?? "all",
  ]);
}

export function intervalBoundary(
  anchor: Date,
  interval: LimitInterval,
  count: number,
  index: number,
) {
  if (interval === "minute" || interval === "hour")
    return new Date(
      anchor.getTime() +
        index * count * (interval === "minute" ? 60000 : 3600000),
    );
  return accrualBoundary(anchor, interval, count, index);
}

export function intervalWindow(
  anchor: Date,
  interval: LimitInterval,
  count: number,
  now: Date,
) {
  let low = 0;
  let high = 1;
  const boundary = (index: number) =>
    intervalBoundary(anchor, interval, count, index);
  while (boundary(high) <= now) high *= 2;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (boundary(mid) <= now) low = mid;
    else high = mid;
  }
  return { start: boundary(low), end: boundary(low + 1) };
}

export function calendarIntervalWindow(
  interval: LimitInterval,
  count: number,
  now: Date,
) {
  const anchor = new Date(
    interval === "week" ? "1970-01-05T00:00:00Z" : "1970-01-01T00:00:00Z",
  );
  return intervalWindow(anchor, interval, count, now);
}

/** Fixed calendar windows in UTC; month length follows the calendar. */
export function limitWindow(window: CalendarLimitWindow, now: Date) {
  return calendarIntervalWindow(window, 1, now);
}
