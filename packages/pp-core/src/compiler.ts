import { conditionKind, type Mapper, type MapperCondition, type MapperLinks, type MapperRule, type NavTrigger, type Route } from "pp-sdk";
import { conditionKey, orderConditionKeys } from "./conditions";
import type { PageView } from "./pageviews";
import { EXIT, type PredictionCell, type PredictionTable } from "./predictor";

export interface MapperOptions {
  /** Minimum probability for a target. Default 0.2. */
  threshold?: number;
  /** Minimum page views for a condition to get a rule. Default 20. */
  minSupport?: number;
  /** Most targets per rule. Default 3. */
  maxTargets?: number;
  /**
   * Score targets among the page views that went on to another page, leaving
   * out those that ended the session, as Guess.js does. Default false: a
   * target's probability counts exits, so it is the chance a prefetch is used.
   */
  excludeExits?: boolean;
  /**
   * Minimum probability for a target that users mostly reach by a button or a
   * form, which no link-based prefetch can cover. Default 1: such targets need
   * the threshold like the others.
   */
  actionThreshold?: number;
  /** Share of each route-to-target navigation started by a button or a form, from `actionShares`. */
  actionShares?: ReadonlyMap<string, number>;
}

export const DEFAULT_MAPPER_OPTIONS: Required<MapperOptions> = {
  threshold: 0.2,
  minSupport: 20,
  maxTargets: 3,
  excludeExits: false,
  actionThreshold: 1,
  actionShares: new Map(),
};

const ACTION_TRIGGERS: ReadonlySet<NavTrigger> = new Set(["programmatic", "form"]);

export function actionKey(route: Route, target: Route): string {
  return `${route} ${target}`;
}

/** For each route-to-target navigation, the share of those with a known trigger that a button or a form started. */
export function actionShares(pageviews: Iterable<PageView>): Map<string, number> {
  const counts = new Map<string, { action: number; n: number }>();
  for (const pv of pageviews) {
    if (pv.next_route === null || pv.trigger === undefined) continue;
    const key = actionKey(pv.route, pv.next_route);
    const c = counts.get(key) ?? { action: 0, n: 0 };
    c.n++;
    if (ACTION_TRIGGERS.has(pv.trigger)) c.action++;
    counts.set(key, c);
  }
  return new Map([...counts].map(([key, c]) => [key, c.action / c.n]));
}

/** Why a candidate target did or did not make it into the mapper. */
export type CandidateStatus = "rule" | "below_threshold" | "low_support" | "covered" | "over_cap" | "same_as_backoff";

export interface Candidate {
  route: Route;
  /** Unrounded probability from the prediction table. */
  p: number;
  /** Page views behind `p`: `p * n`, rounded. */
  count: number;
  status: CandidateStatus;
}

export interface ConditionReport {
  when: MapperCondition;
  /** The routes before this one, most recent last; `[]` for no history. */
  after: Route[];
  n: number;
  /** Whether the context becomes a mapper rule. A rule with history may have no targets. */
  rule: boolean;
  /** Every next route in the cell, most likely first. Exits are not candidates. */
  candidates: Candidate[];
}

/** Group a table's cells by route, routes sorted. */
export function cellsByRoute(table: PredictionTable): Map<Route, PredictionCell[]> {
  const byRoute = new Map<Route, PredictionCell[]>();
  for (const cell of table.cells) {
    const list = byRoute.get(cell.route);
    if (list) list.push(cell);
    else byRoute.set(cell.route, [cell]);
  }
  return new Map([...byRoute].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Classify every candidate of one route's cells.
 * Contexts are visited by condition, then from the shortest history to the
 * longest. A scroll or dwell rule drops targets already in the land rule or a
 * lower rule of its kind; area and hover rules drop only land targets, because
 * they fire on intent that the earlier rules did not see. Both are resolved
 * under the context's own history, the way the executor picks rules. A
 * context with history becomes a rule only when its targets differ from those
 * of the rule it backs off to.
 */
export function explainRoute(cells: readonly PredictionCell[], options: MapperOptions = {}): ConditionReport[] {
  const { threshold, minSupport, maxTargets, excludeExits, actionThreshold, actionShares: shares } = { ...DEFAULT_MAPPER_OPTIONS, ...options };
  const byKey = new Map<string, PredictionCell[]>();
  for (const cell of cells) {
    const key = conditionKey(cell.when);
    const list = byKey.get(key);
    if (list) list.push(cell);
    else byKey.set(key, [cell]);
  }
  /** Targets of each emitted rule, by condition key and history. */
  const ruleTargets = new Map<string, Route[]>();
  /** What the executor prefetches for a condition under `after`: the rule with the longest matching history. */
  const effective = (key: string, after: readonly Route[]): Route[] => {
    for (let i = 0; i <= after.length; i++) {
      const targets = ruleTargets.get(ruleKey(key, after.slice(i)));
      if (targets) return targets;
    }
    return [];
  };
  const earlierOfKind = { scroll: [] as string[], dwell: [] as string[] };
  const reports: ConditionReport[] = [];
  for (const key of orderConditionKeys(byKey.keys())) {
    const ordered = byKey.get(key)!.sort((a, b) => a.after.length - b.after.length || compare(afterKey(a.after), afterKey(b.after)));
    const kind = conditionKind(ordered[0]!.when);
    for (const cell of ordered) {
      const covered = new Set(kind === "land" ? [] : effective("land", cell.after));
      if (kind === "scroll" || kind === "dwell") for (const lower of earlierOfKind[kind]) for (const t of effective(lower, cell.after)) covered.add(t);
      const stay = excludeExits ? 1 - (cell.next[EXIT] ?? 0) : 1;
      const candidates: Candidate[] = Object.entries(cell.next)
        .filter(([route]) => route !== EXIT)
        .map(([route, p]) => ({ route, p: stay > 0 ? p / stay : 0, count: Math.round(p * cell.n), status: "rule" as CandidateStatus }))
        .sort((a, b) => b.p - a.p || compare(a.route, b.route));
      let emitted = 0;
      for (const c of candidates) {
        const bar = (shares.get(actionKey(cell.route, c.route)) ?? 0) >= 0.5 ? Math.min(threshold, actionThreshold) : threshold;
        if (cell.n < minSupport) c.status = "low_support";
        else if (c.p < bar) c.status = "below_threshold";
        else if (covered.has(c.route)) c.status = "covered";
        else if (emitted >= maxTargets) c.status = "over_cap";
        else emitted++;
      }
      const kept = candidates.filter((c) => c.status === "rule");
      let rule: boolean;
      if (cell.n < minSupport) rule = false;
      else if (cell.after.length === 0) rule = kept.length > 0;
      else rule = !sameTargets(kept.map((c) => c.route), effective(key, cell.after.slice(1)));
      if (rule) ruleTargets.set(ruleKey(key, cell.after), kept.map((c) => c.route));
      else if (cell.after.length > 0) for (const c of kept) c.status = "same_as_backoff";
      reports.push({ when: cell.when, after: cell.after, n: cell.n, rule, candidates });
    }
    if (kind === "scroll" || kind === "dwell") earlierOfKind[kind].push(key);
  }
  return reports;
}

/** Turn a prediction table into mapper rules. */
/** `meta.links`, from a `LinkCounter`, tells the executor which URL of each predicted template to prefetch. */
export function compileMapper(table: PredictionTable, meta: { version: number; links?: MapperLinks }, options: MapperOptions = {}): Mapper {
  const { threshold, minSupport } = { ...DEFAULT_MAPPER_OPTIONS, ...options };
  const routes: Record<Route, MapperRule[]> = {};
  for (const [route, cells] of cellsByRoute(table)) {
    const rules: MapperRule[] = [];
    for (const report of explainRoute(cells, options)) {
      if (!report.rule) continue;
      const prefetch = report.candidates.filter((c) => c.status === "rule").map((c) => ({ route: c.route, p: round2(c.p) }));
      rules.push({ when: report.when, ...(report.after.length ? { after: report.after } : {}), prefetch });
    }
    if (rules.length) routes[route] = rules;
  }
  return {
    version: meta.version,
    method: table.method,
    threshold,
    min_support: minSupport,
    pageviews: table.trained_on.pageviews,
    routes,
    ...(meta.links && Object.keys(meta.links).length ? { links: meta.links } : {}),
  };
}

/** True when two mappers would make the same decisions. */
export function sameRules(a: Mapper | undefined, b: Mapper | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    JSON.stringify(a.routes) === JSON.stringify(b.routes) &&
    JSON.stringify(a.links ?? {}) === JSON.stringify(b.links ?? {})
  );
}

export function round2(p: number): number {
  return Math.round(p * 100) / 100;
}

function afterKey(after: readonly Route[]): string {
  return JSON.stringify(after);
}

function ruleKey(conditionKey: string, after: readonly Route[]): string {
  return `${conditionKey} ${afterKey(after)}`;
}

function sameTargets(a: readonly Route[], b: readonly Route[]): boolean {
  return a.length === b.length && a.every((route) => b.includes(route));
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
