import { scrollDepthPct, type MapperCondition, type MapperRule, type MapperTarget, type PrefetchVia, type Route, type RouteMatcher } from "pp-sdk";
import type { DemoState, PrefetchEntry } from "./store";

export type ConditionKindName = "land" | "scroll" | "dwell" | "area" | "hover" | "form";

export function kindOf(when: MapperCondition): ConditionKindName {
  if (when === "land") return "land";
  if ("scroll" in when) return "scroll";
  if ("dwell_ms" in when) return "dwell";
  if ("area" in when) return "area";
  if ("hover" in when) return "hover";
  return "form";
}

/** `sidebar:dc81` reads as "sidebar". */
export const groupName = (id: string) => id.split(":")[0] ?? id;

export const pct = (p: number) => `${Math.round(p * 100)}%`;

/** Where an executor URL came from, in a few words. */
export const VIA_TEXT: Record<PrefetchVia, string> = {
  link: "a link",
  learned: "what visitors chose here",
  static: "the template",
  params: "this page's parameters",
  recent: "a page you visited",
  app: "the app",
};

const conditionKey = (when: MapperCondition) => JSON.stringify(when);
export { conditionKey };

/** The rule a history rule overrides: same condition, the longest shorter history it ends with. */
export function backoffOf(rule: MapperRule, rules: readonly MapperRule[]): MapperRule | undefined {
  const after = rule.after ?? [];
  const key = conditionKey(rule.when);
  let best: MapperRule | undefined;
  for (const r of rules) {
    const a = r.after ?? [];
    if (conditionKey(r.when) !== key || a.length >= after.length) continue;
    if (!a.every((x, i) => after[after.length - a.length + i] === x)) continue;
    if (!best || a.length > (best.after ?? []).length) best = r;
  }
  return best;
}

/**
 * Targets that rules firing earlier on this page already prefetch, the way the
 * compiler counts them: the land rule for every other condition, plus lower
 * thresholds for scroll and dwell rules.
 */
export function coveredBefore(rule: MapperRule, rules: readonly MapperRule[]): Set<Route> {
  const kind = kindOf(rule.when);
  const covered = new Set<Route>();
  for (const r of rules) {
    const k = kindOf(r.when);
    const lower =
      (k === "scroll" && kind === "scroll" && (r.when as { scroll: number }).scroll < (rule.when as { scroll: number }).scroll) ||
      (k === "dwell" && kind === "dwell" && (r.when as { dwell_ms: number }).dwell_ms < (rule.when as { dwell_ms: number }).dwell_ms);
    if ((k === "land" && kind !== "land") || lower) for (const t of r.prefetch) covered.add(t.route);
  }
  return covered;
}

export interface ConditionState {
  met: boolean;
  why?: string;
}

/** Whether a rule's condition holds right now, and if not, what it is waiting for. */
export function conditionState(when: MapperCondition, state: DemoState): ConditionState {
  const kind = kindOf(when);
  if (kind === "land") return { met: true };
  if (kind === "scroll") {
    const want = (when as { scroll: number }).scroll;
    const depth = scrollDepthPct(window.scrollY, window.innerHeight, document.documentElement.scrollHeight);
    return depth >= want ? { met: true } : { met: false, why: `at ${depth}%` };
  }
  if (kind === "dwell") {
    const left = Math.ceil(((when as { dwell_ms: number }).dwell_ms - (performance.now() - state.pageStartedAt)) / 1000);
    return left <= 0 ? { met: true } : { met: false, why: `in ${left} s` };
  }
  if (kind === "form") return state.startedForms.has((when as { form: string }).form) ? { met: true } : { met: false, why: "type in the form" };
  return { met: false, why: "waiting" };
}

/** Links on the page to `template`, other than the current page. */
export function linksTo(template: Route, matcher: RouteMatcher): string[] {
  return [...document.querySelectorAll("a[href]")]
    .map((a) => new URL(a.getAttribute("href") ?? "", location.href).pathname)
    .filter((p) => p !== location.pathname && matcher.match(p) === template);
}

export type TargetStatus =
  | { kind: "done"; entry: PrefetchEntry }
  | { kind: "earlier" }
  | { kind: "wait"; why: string }
  | { kind: "no-url" }
  | { kind: "limit" };

/** Why a target of a rule on this page was or was not prefetched. */
export function targetState(rule: MapperRule, target: MapperTarget, state: DemoState, matcher: RouteMatcher): TargetStatus {
  const entry = state.prefetchLog.find((p) => p.pageSeq === state.pageSeq && p.target === target.route);
  if (entry) return { kind: "done", entry };
  const links = linksTo(target.route, matcher);
  if (links.some((p) => state.prefetched.has(p))) return { kind: "earlier" };
  const condition = conditionState(rule.when, state);
  if (!condition.met) return { kind: "wait", why: condition.why ?? "waiting" };
  if (links.length === 0) return { kind: "no-url" };
  return { kind: "limit" };
}

export const targetSet = (rule: MapperRule | undefined) => (rule ? rule.prefetch.map((t) => t.route).sort().join(" ") : "");

/** Why a history rule with no targets is off: an earlier rule covers it, or few visitors on this path go there. */
export function offReason(rule: MapperRule, pageRules: readonly MapperRule[], routeRules: readonly MapperRule[]): string {
  const earlier = coveredBefore(rule, pageRules);
  const usual = backoffOf(rule, routeRules)?.prefetch ?? [];
  return usual.length && usual.every((t) => earlier.has(t.route)) ? "already covered" : "rare for your path";
}
