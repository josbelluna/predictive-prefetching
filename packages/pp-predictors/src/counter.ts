import { conditionFromKey, conditionKey, conditionsMet, EXIT, type PageView, type PredictionCell, type PredictionTable, type Predictor } from "pp-core";
import type { Route } from "pp-sdk";

export interface Cell {
  /** Page views on this route where the condition held, including ones that ended the session. */
  n: number;
  /** How many of them went on to each next route. */
  next: Map<Route, number>;
}

type Counted = Pick<PageView, "route" | "next_route" | "scroll_pct" | "dwell_ms" | "hovers" | "areas" | "forms">;

/** `count(route, condition, next) / count(route, condition)`, with no history. */
export class CounterPredictor implements Predictor {
  readonly method = "counter";
  /** Route, then condition key, then counts. */
  readonly cells = new Map<Route, Map<string, Cell>>();
  pageviews = 0;
  /** Set by `add`; the server clears it after rebuilding the mapper. */
  dirty = false;

  add(pv: Counted): void {
    this.pageviews++;
    this.dirty = true;
    const byCondition = getOrSet(this.cells, pv.route, () => new Map<string, Cell>());
    for (const c of conditionsMet(pv)) {
      const cell = getOrSet(byCondition, conditionKey(c), () => ({ n: 0, next: new Map<Route, number>() }));
      cell.n++;
      if (pv.next_route !== null) cell.next.set(pv.next_route, (cell.next.get(pv.next_route) ?? 0) + 1);
    }
  }

  table(): PredictionTable {
    const cells: PredictionCell[] = [];
    for (const [route, byCondition] of this.cells) {
      for (const [key, { n, next }] of byCondition) {
        const p: Record<string, number> = {};
        let navigations = 0;
        for (const [target, count] of next) {
          p[target] = count / n;
          navigations += count;
        }
        if (navigations < n) p[EXIT] = (n - navigations) / n;
        cells.push({ route, after: [], when: conditionFromKey(key), n, next: p });
      }
    }
    return { method: this.method, trained_on: { pageviews: this.pageviews }, cells };
  }
}

function getOrSet<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}
