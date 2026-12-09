import { DWELL_THRESHOLDS_MS, SCROLL_THRESHOLDS, type MapperCondition } from "pp-sdk";
import type { PageView } from "./pageviews";

/** Conditions every route can use, in the order rules are emitted. Area, hover, and form conditions follow. */
export const CONDITIONS: readonly MapperCondition[] = [
  "land",
  ...SCROLL_THRESHOLDS.map((scroll) => ({ scroll })),
  ...DWELL_THRESHOLDS_MS.map((dwell_ms) => ({ dwell_ms })),
];

export function conditionKey(c: MapperCondition): string {
  if (c === "land") return "land";
  if ("scroll" in c) return `scroll:${c.scroll}`;
  if ("dwell_ms" in c) return `dwell:${c.dwell_ms}`;
  if ("area" in c) return `area:${c.area}`;
  return "hover" in c ? `hover:${c.hover}` : `form:${c.form}`;
}

export function conditionFromKey(key: string): MapperCondition {
  if (key === "land") return "land";
  const i = key.indexOf(":");
  const kind = key.slice(0, i);
  const value = key.slice(i + 1);
  if (kind === "scroll") return { scroll: Number(value) };
  if (kind === "dwell") return { dwell_ms: Number(value) };
  if (kind === "area") return { area: value };
  return kind === "hover" ? { hover: value } : { form: value };
}

type Observed = Pick<PageView, "scroll_pct" | "dwell_ms" | "hovers" | "areas" | "forms">;

/** Conditions that held before the user left the page: fixed ones in order, then areas, hovers, and forms. */
export function conditionsMet(pv: Observed): MapperCondition[] {
  const fixed = CONDITIONS.filter((c) => {
    if (c === "land") return true;
    return "scroll" in c ? pv.scroll_pct >= c.scroll : pv.dwell_ms >= (c as { dwell_ms: number }).dwell_ms;
  });
  return [
    ...fixed,
    ...pv.areas.map((area) => ({ area })),
    ...pv.hovers.map((hover) => ({ hover })),
    ...pv.forms.map((form) => ({ form })),
  ];
}

/**
 * When a condition that held on the page view first held, in ms after the
 * page view started; `undefined` when the page view does not record it.
 */
export function heldAt(pv: Pick<PageView, "held_at">, c: MapperCondition): number | undefined {
  if (c === "land") return 0;
  if ("dwell_ms" in c) return c.dwell_ms;
  return pv.held_at?.[conditionKey(c)];
}

/** Condition keys in emission order: fixed conditions, then areas, hovers, and forms, each sorted. */
export function orderConditionKeys(keys: Iterable<string>): string[] {
  const present = new Set(keys);
  const fixed = CONDITIONS.map(conditionKey).filter((k) => present.has(k));
  const rest = (prefix: string) => [...present].filter((k) => k.startsWith(prefix)).sort();
  return [...fixed, ...rest("area:"), ...rest("hover:"), ...rest("form:")];
}
