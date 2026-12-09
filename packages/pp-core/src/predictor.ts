import type { MapperCondition, MapperMethod, Route } from "pp-sdk";
import type { PageView, Split } from "./pageviews";

/** The label of a page view that ended the session. It is part of every distribution but never a prefetch target. */
export const EXIT = "<exit>";

/** What one predictor learned about one context `(route, after, condition)`. */
export interface PredictionCell {
  route: Route;
  /** The routes before this one, most recent last; `[]` for no history. */
  after: Route[];
  when: MapperCondition;
  /** Page views behind this cell, including ones that ended the session. */
  n: number;
  /** Probability of each next route, and of `EXIT`. */
  next: Record<string, number>;
}

/** The output every predictor shares; the compiler turns it into a mapper. */
export interface PredictionTable {
  method: MapperMethod;
  trained_on: { split?: Split; pageviews: number; k?: number };
  cells: PredictionCell[];
}

export interface Predictor {
  readonly method: MapperMethod;
  /** Learn from one completed page view (online) or from a whole split (batch). */
  add(pv: PageView): void;
  table(): PredictionTable;
}
