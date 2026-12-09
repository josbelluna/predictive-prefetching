import { conditionKind, isIntentKind, matchingRules, type Mapper, type Route } from "pp-sdk";
import { conditionKey, conditionsMet, heldAt } from "./conditions";
import type { PageView } from "./pageviews";
import { EXIT, type PredictionCell, type PredictionTable } from "./predictor";

/**
 * Offline evaluation on the test split. Predictors are
 * scored on what they predict when the page loads, before any rules are
 * compiled; mappers are replayed the way the executor applies them, with
 * every condition that held before the user left.
 */

/** Probability given to a next page the predictor never saw, so one miss does not make the log loss infinite. */
export const LOG_LOSS_FLOOR = 1e-4;

/** Page views whose navigation the client did not see (exits, older SDKs) are grouped as `none`. */
export type TriggerKey = string;

export interface PredictorMetrics {
  method: string;
  /** Cells in the prediction table. */
  contexts: number;
  /** Test page views, exits included. */
  evaluated: number;
  /** Test page views that went on to another page. */
  navigations: number;
  /** Over every test page view, the exit included as an outcome (Equation `eq:logloss`). */
  log_loss: number;
  /** Over navigations only, with each distribution renormalized without the exit. */
  log_loss_navigations: number;
  /** Share of navigations whose next route is among the three most likely non-exit routes. */
  top3: number;
  /** Share of test page views whose route had no cell at all. */
  unseen_routes: number;
}

type Scored = Pick<PageView, "route" | "history" | "next_route">;

/** The `land` cell the executor would use: the longest history that is a suffix of the page view's. */
function landCell(byRoute: Map<Route, PredictionCell[]>, pv: Scored): PredictionCell | undefined {
  let best: PredictionCell | undefined;
  for (const cell of byRoute.get(pv.route) ?? []) {
    if (cell.when !== "land" || !isSuffix(cell.after, pv.history)) continue;
    if (!best || cell.after.length > best.after.length) best = cell;
  }
  return best;
}

export function predictorMetrics(table: PredictionTable, test: readonly Scored[]): PredictorMetrics {
  const byRoute = new Map<Route, PredictionCell[]>();
  for (const cell of table.cells) {
    const list = byRoute.get(cell.route);
    if (list) list.push(cell);
    else byRoute.set(cell.route, [cell]);
  }
  let loss = 0;
  let navLoss = 0;
  let navigations = 0;
  let top3 = 0;
  let unseen = 0;
  for (const pv of test) {
    const cell = landCell(byRoute, pv);
    if (!cell) unseen++;
    const next = cell?.next ?? {};
    const outcome = pv.next_route ?? EXIT;
    loss -= Math.log(Math.max(next[outcome] ?? 0, LOG_LOSS_FLOOR));
    if (pv.next_route === null) continue;
    navigations++;
    const stay = 1 - (next[EXIT] ?? 0);
    navLoss -= Math.log(Math.max(stay > 0 ? (next[pv.next_route] ?? 0) / stay : 0, LOG_LOSS_FLOOR));
    const ranked = Object.entries(next)
      .filter(([route]) => route !== EXIT)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, 3)
      .map(([route]) => route);
    if (ranked.includes(pv.next_route)) top3++;
  }
  return {
    method: table.method,
    contexts: table.cells.length,
    evaluated: test.length,
    navigations,
    log_loss: test.length ? loss / test.length : 0,
    log_loss_navigations: navigations ? navLoss / navigations : 0,
    top3: navigations ? top3 / navigations : 0,
    unseen_routes: test.length ? unseen / test.length : 0,
  };
}

/** A prefetch a policy makes on a page view. */
export interface Decision {
  route: Route;
  /** When it fires, in ms after the page view started; `undefined` when the page view does not record when its condition held. */
  at_ms: number | undefined;
}

/** Prefetches for one page view. */
export type Policy = (pv: PageView) => Decision[];

export interface ReplayOptions {
  /** Most prefetches per page view from land, scroll, and dwell rules, as in the executor. Default 3. */
  maxPerPage?: number;
  /** Most prefetches per page view from hover, area, and form rules. Default 3. */
  maxIntentPerPage?: number;
}

/**
 * The executor's decisions for a page view: every rule whose condition held
 * before the user left, chosen by the longest matching history, within the
 * two per-page budgets. A target named by several rules fires with the
 * earliest of them.
 */
export function mapperPolicy(mapper: Mapper, options: ReplayOptions = {}): Policy {
  const maxPerPage = options.maxPerPage ?? 3;
  const maxIntentPerPage = options.maxIntentPerPage ?? 3;
  return (pv) => {
    const held = new Set(conditionsMet(pv).map(conditionKey));
    const done = new Map<Route, number | undefined>();
    let count = 0;
    let intentCount = 0;
    for (const rule of matchingRules(mapper.routes[pv.route] ?? [], pv.history)) {
      if (!held.has(conditionKey(rule.when))) continue;
      const intent = isIntentKind(conditionKind(rule.when));
      const at = heldAt(pv, rule.when);
      for (const target of rule.prefetch) {
        if (target.route === pv.route) continue;
        if (done.has(target.route)) {
          const before = done.get(target.route);
          if (at !== undefined && (before === undefined || at < before)) done.set(target.route, at);
          continue;
        }
        if ((intent ? intentCount : count) >= (intent ? maxIntentPerPage : maxPerPage)) break;
        done.set(target.route, at);
        if (intent) intentCount++;
        else count++;
      }
    }
    return [...done].map(([route, at_ms]) => ({ route, at_ms }));
  };
}

/** The upper bound: prefetch exactly the page the user goes to next, as soon as the page loads. */
export const oraclePolicy: Policy = (pv) => (pv.next_route === null ? [] : [{ route: pv.next_route, at_ms: 0 }]);

/** Prefetch the `n` routes most often navigated to in training, whatever the current page. */
export function popularityPolicy(train: readonly PageView[], n = 3): Policy {
  const counts = new Map<Route, number>();
  for (const pv of train) if (pv.next_route !== null) counts.set(pv.next_route, (counts.get(pv.next_route) ?? 0) + 1);
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([route]) => route);
  return (pv) =>
    ranked
      .filter((route) => route !== pv.route)
      .slice(0, n)
      .map((route) => ({ route, at_ms: 0 }));
}

/** Nearest-rank percentiles of lead times, in ms. */
export interface LeadTime {
  /** Hits whose firing time is known. */
  n: number;
  p25: number | null;
  p50: number | null;
  p75: number | null;
}

export interface ReplayCounts {
  pageviews: number;
  navigations: number;
  prefetches: number;
  /** Prefetches of the route the user went to next. */
  hits: number;
  /** `hits / prefetches`. */
  precision: number;
  /** `hits / navigations`. */
  recall: number;
  /** For hits, the time from the prefetch firing to the user leaving the page: how long the prefetch had to finish. */
  lead_ms: LeadTime;
}

export interface ReplayMetrics extends ReplayCounts {
  policy: string;
  /** Share of page views with at least one prefetch. */
  coverage: number;
  prefetches_per_pageview: number;
  /** The same counts for the page views whose navigation started each way. */
  by_trigger: Record<TriggerKey, ReplayCounts>;
}

type Tally = Omit<ReplayCounts, "precision" | "recall" | "lead_ms"> & { leads: number[] };

export function replay(name: string, policy: Policy, test: readonly PageView[]): ReplayMetrics {
  const total = emptyTally();
  const byTrigger = new Map<TriggerKey, Tally>();
  let covered = 0;
  for (const pv of test) {
    const decisions = policy(pv);
    const hit = pv.next_route === null ? undefined : decisions.find((d) => d.route === pv.next_route);
    if (decisions.length) covered++;
    const key = pv.next_route === null ? "exit" : (pv.trigger ?? "none");
    let group = byTrigger.get(key);
    if (!group) byTrigger.set(key, (group = emptyTally()));
    for (const c of [total, group]) {
      c.pageviews++;
      if (pv.next_route !== null) c.navigations++;
      c.prefetches += decisions.length;
      if (hit) {
        c.hits++;
        if (hit.at_ms !== undefined) c.leads.push(Math.max(0, pv.dwell_ms - hit.at_ms));
      }
    }
  }
  return {
    policy: name,
    ...finish(total),
    coverage: test.length ? covered / test.length : 0,
    prefetches_per_pageview: test.length ? total.prefetches / test.length : 0,
    by_trigger: Object.fromEntries([...byTrigger].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, c]) => [k, finish(c)])),
  };
}

function emptyTally(): Tally {
  return { pageviews: 0, navigations: 0, prefetches: 0, hits: 0, leads: [] };
}

function finish({ leads, ...c }: Tally): ReplayCounts {
  const sorted = leads.sort((a, b) => a - b);
  const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]! : null);
  return {
    ...c,
    precision: c.prefetches ? c.hits / c.prefetches : 0,
    recall: c.navigations ? c.hits / c.navigations : 0,
    lead_ms: { n: sorted.length, p25: at(0.25), p50: at(0.5), p75: at(0.75) },
  };
}

function isSuffix(after: readonly Route[], history: readonly Route[]): boolean {
  if (after.length > history.length) return false;
  const offset = history.length - after.length;
  return after.every((route, i) => history[offset + i] === route);
}
