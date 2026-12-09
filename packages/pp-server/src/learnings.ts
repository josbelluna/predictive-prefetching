import { cellsByRoute, DEFAULT_MAPPER_OPTIONS, EXIT, explainRoute, type ConditionReport, type MapperOptions, type PredictionTable } from "pp-core";
import type { Mapper, MapperMethod, Route } from "pp-sdk";

export interface RouteLearnings {
  pageviews: number;
  /** Share of page views that ended the session. */
  exit_rate: number;
  /** Every condition seen on the route, in emission order, with every candidate and its status. */
  conditions: ConditionReport[];
}

export interface Learnings {
  /** The mapper clients get, if any. */
  mapper: { method: MapperMethod; version: number; pageviews: number } | null;
  options: Required<MapperOptions>;
  /** Page views behind the table, from the live counter or a replay of stored events. */
  pageviews: number;
  routes: Record<Route, RouteLearnings>;
  /** Rules of `mapper.ml.json`, for comparison, when it exists. */
  ml: { version: number; routes: Mapper["routes"] } | null;
}

/** What was learned per route and why (the learnings page). */
export function buildLearnings(
  table: PredictionTable,
  meta: { mapper?: Mapper | undefined; ml?: Mapper | undefined; options?: MapperOptions } = {},
): Learnings {
  const options = { ...DEFAULT_MAPPER_OPTIONS, ...meta.options };
  const routes: Record<Route, RouteLearnings> = {};
  for (const [route, cells] of cellsByRoute(table)) {
    const land = cells.find((c) => c.when === "land" && c.after.length === 0);
    routes[route] = {
      pageviews: land?.n ?? 0,
      exit_rate: land?.next[EXIT] ?? 0,
      conditions: explainRoute(cells, options),
    };
  }
  const { mapper, ml } = meta;
  return {
    mapper: mapper ? { method: mapper.method, version: mapper.version, pageviews: mapper.pageviews } : null,
    options,
    pageviews: table.trained_on.pageviews,
    routes,
    ml: ml ? { version: ml.version, routes: ml.routes } : null,
  };
}
