import { conditionFromKey, conditionKey, conditionsMet, EXIT, MAX_HISTORY, type PageView, type PredictionCell, type PredictionTable, type Predictor } from "pp-core";
import type { Route } from "pp-sdk";
import type { Cell } from "./counter";

export interface GraphOptions {
  /** Longest route history a context uses, at most `MAX_HISTORY`. Default 2. */
  k?: number;
  /** Smoothing strength toward the shorter history. Default 2. */
  alpha?: number;
  /** Page views a context with history needs to be kept in the table. Default 20. */
  minSupport?: number;
}

export const DEFAULT_GRAPH_OPTIONS: Required<GraphOptions> = { k: 2, alpha: 2, minSupport: 20 };

export interface GraphCell extends Cell {
  /** The routes before this one, most recent last. */
  after: Route[];
}

type Counted = Pick<PageView, "route" | "history" | "next_route" | "scroll_pct" | "dwell_ms" | "hovers" | "areas" | "forms">;

/**
 * Variable-order Markov model over the session's routes:
 * `p(next | after, route, condition)` for every suffix `after` of the history
 * up to length `k`, each smoothed toward the cell it backs off to,
 * `(count(next) + alpha * q(next)) / (n + alpha)`. The `after: []` cells are the
 * counter's.
 */
export class GraphPredictor implements Predictor {
  readonly method = "graph";
  readonly k: number;
  readonly alpha: number;
  readonly minSupport: number;
  /** Route, then condition key, then `afterKey(after)`, then counts. */
  readonly cells = new Map<Route, Map<string, Map<string, GraphCell>>>();
  pageviews = 0;
  /** Set by `add`; the server clears it after rebuilding the mapper. */
  dirty = false;

  constructor(options: GraphOptions = {}) {
    const { k, alpha, minSupport } = { ...DEFAULT_GRAPH_OPTIONS, ...options };
    if (!Number.isInteger(k) || k < 0 || k > MAX_HISTORY) throw new Error(`k must be an integer from 0 to ${MAX_HISTORY}`);
    if (!(alpha >= 0)) throw new Error("alpha must be at least 0");
    this.k = k;
    this.alpha = alpha;
    this.minSupport = minSupport;
  }

  add(pv: Counted): void {
    this.pageviews++;
    this.dirty = true;
    const byCondition = getOrSet(this.cells, pv.route, () => new Map<string, Map<string, GraphCell>>());
    const suffixes = Array.from({ length: Math.min(this.k, pv.history.length) + 1 }, (_, j) => (j === 0 ? [] : pv.history.slice(-j)));
    for (const c of conditionsMet(pv)) {
      const byAfter = getOrSet(byCondition, conditionKey(c), () => new Map<string, GraphCell>());
      for (const after of suffixes) {
        const cell = getOrSet(byAfter, afterKey(after), () => ({ after, n: 0, next: new Map<Route, number>() }));
        cell.n++;
        if (pv.next_route !== null) cell.next.set(pv.next_route, (cell.next.get(pv.next_route) ?? 0) + 1);
      }
    }
  }

  table(): PredictionTable {
    const cells: PredictionCell[] = [];
    for (const [route, byCondition] of this.cells) {
      for (const [key, byAfter] of byCondition) {
        const when = conditionFromKey(key);
        const smoothed = new Map<string, Record<string, number>>();
        // Each cell's backoff is one shorter, so visiting by length means `q` is always ready.
        const ordered = [...byAfter.values()].sort((a, b) => a.after.length - b.after.length);
        for (const { after, n, next } of ordered) {
          const counts: Record<string, number> = {};
          let navigations = 0;
          for (const [target, count] of next) {
            counts[target] = count;
            navigations += count;
          }
          if (navigations < n) counts[EXIT] = n - navigations;
          const q = after.length === 0 ? undefined : smoothed.get(afterKey(after.slice(1)))!;
          const p: Record<string, number> = {};
          if (q === undefined) {
            for (const [target, count] of Object.entries(counts)) p[target] = count / n;
          } else {
            for (const target of new Set([...Object.keys(counts), ...Object.keys(q)])) {
              const value = ((counts[target] ?? 0) + this.alpha * (q[target] ?? 0)) / (n + this.alpha);
              if (value > 0) p[target] = value;
            }
          }
          smoothed.set(afterKey(after), p);
          if (after.length === 0 || n >= this.minSupport) cells.push({ route, after, when, n, next: p });
        }
      }
    }
    return { method: this.method, trained_on: { pageviews: this.pageviews, k: this.k }, cells };
  }
}

function afterKey(after: readonly Route[]): string {
  return JSON.stringify(after);
}

function getOrSet<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}
