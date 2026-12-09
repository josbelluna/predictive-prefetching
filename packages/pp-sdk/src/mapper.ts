import type { Route } from "./telemetry/schema";

/**
 * The mapper: per-route prefetch rules. Compiled by
 * pp-core from a predictor's prediction table and applied by the executor.
 */

/** Scroll depths (percent) and time-on-page thresholds (ms) that conditions can name. */
export const SCROLL_THRESHOLDS = [25, 50, 75] as const;
export const DWELL_THRESHOLDS_MS = [2000, 10000, 30000] as const;
/** How long the pointer must rest on a link for a `hover` condition to hold. */
export const HOVER_MIN_MS = 100;
/** How long the pointer must rest in a link group for an `area` condition to hold. */
export const AREA_MIN_MS = 300;
/** Most previous page views a rule's `after` can name (`K`). */
export const MAX_HISTORY = 3;

export type MapperCondition =
  | "land"
  | { scroll: number }
  | { dwell_ms: number }
  /** A link group ID, see `LinkGroups`. */
  | { area: string }
  /** The route template of the hovered link. */
  | { hover: Route }
  /** A form ID: a `data-pp-form` slug or the template of the form's action. */
  | { form: string };
export type MapperMethod = "counter" | "graph" | "ml";
export const MAPPER_METHODS: readonly MapperMethod[] = ["counter", "graph", "ml"];

/** What v0.3 called the counter; mappers written then still load. */
export const LEGACY_COUNTER_METHOD = "counting";

export interface MapperTarget {
  route: Route;
  /** Probability that this route is the next page view, rounded to two decimals. */
  p: number;
}

export interface MapperRule {
  when: MapperCondition;
  /**
   * The routes before this one, most recent last; absent means `[]`. The
   * executor uses the rule with the longest `after` that is a suffix of the
   * session's history. A rule with `after` may have no targets, which turns
   * off the shorter rule in that history.
   */
  after?: Route[];
  prefetch: MapperTarget[];
}

/**
 * By page pathname, then by target template: the next pathnames visitors
 * chose from that page, most chosen first. Rules decide whether to prefetch
 * a template; this decides which URL of it.
 */
export type MapperLinks = Record<string, Record<Route, string[]>>;

export interface Mapper {
  /** Increases whenever the rules change. */
  version: number;
  method: MapperMethod;
  threshold: number;
  min_support: number;
  /** Page views the mapper was built from. */
  pageviews: number;
  routes: Record<Route, MapperRule[]>;
  /** Absent from mappers built before pathnames were collected. */
  links?: MapperLinks;
}

/** True for a valid mapper. A v0.3 `"counting"` mapper is accepted and its method rewritten to `"counter"`. */
export function isMapper(value: unknown): value is Mapper {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  if (m.method === LEGACY_COUNTER_METHOD) m.method = "counter";
  if (typeof m.version !== "number" || !MAPPER_METHODS.includes(m.method as MapperMethod)) return false;
  if (!isRecord(m.routes)) return false;
  if (m.links !== undefined && !isLinks(m.links)) return false;
  return Object.values(m.routes).every((rules) => Array.isArray(rules) && rules.every(isRule));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLinks(value: unknown): value is MapperLinks {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (byTarget) => isRecord(byTarget) && Object.values(byTarget).every((paths) => Array.isArray(paths) && paths.every((p) => typeof p === "string")),
    )
  );
}

function isRule(value: unknown): value is MapperRule {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    isCondition(r.when) &&
    (r.after === undefined || (Array.isArray(r.after) && r.after.every((route) => typeof route === "string"))) &&
    Array.isArray(r.prefetch) &&
    r.prefetch.every(
      (t) =>
        typeof t === "object" &&
        t !== null &&
        typeof (t as MapperTarget).route === "string" &&
        typeof (t as MapperTarget).p === "number",
    )
  );
}

function isCondition(value: unknown): value is MapperCondition {
  if (value === "land") return true;
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.scroll === "number" ||
    typeof c.dwell_ms === "number" ||
    typeof c.area === "string" ||
    typeof c.hover === "string" ||
    typeof c.form === "string"
  );
}

export type ConditionKind = "land" | "scroll" | "dwell" | "area" | "hover" | "form";

export function conditionKind(when: MapperCondition): ConditionKind {
  if (when === "land") return "land";
  if ("scroll" in when) return "scroll";
  if ("dwell_ms" in when) return "dwell";
  if ("area" in when) return "area";
  return "hover" in when ? "hover" : "form";
}

/** Area, hover, and form rules fire on what the user is doing, and have their own per-page budget. */
export function isIntentKind(kind: ConditionKind): boolean {
  return kind === "area" || kind === "hover" || kind === "form";
}
