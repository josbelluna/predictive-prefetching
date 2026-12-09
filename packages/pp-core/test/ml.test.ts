import { expect, test } from "vitest";
import { mlRows, parsePredictionTable } from "../src/ml";
import type { PageView, Split } from "../src/pageviews";

const pv = (depth: number, route: string, history: string[], extra: Partial<PageView> = {}): PageView => ({
  sid: "s",
  session_start: "2026-11-10T00:00:00.000Z",
  route,
  path: route,
  history,
  next_route: null,
  scroll_pct: 0,
  dwell_ms: 0,
  depth,
  device: "mobile",
  hovers: [],
  areas: [],
  forms: [],
  ...extra,
});

test("rows carry the conditions that held, the last two routes, and how the user reached the page", () => {
  const rows = mlRows(
    [
      pv(1, "/", [], { next_route: "/shop", trigger: "click", dwell_ms: 2500 }),
      pv(2, "/shop", ["/"], { next_route: "/cart", trigger: "programmatic", scroll_pct: 60 }),
      pv(3, "/cart", ["/", "/shop"], { next_route: "/checkout", trigger: "form", forms: ["checkout"] }),
      pv(4, "/checkout", ["/", "/shop", "/cart"]),
    ],
    new Map<string, Split>([["s", "train"]]),
  );
  expect(rows.map((r) => r.entry)).toEqual(["initial", "click", "programmatic", "form"]);
  expect(rows.map((r) => r.conditions)).toEqual([["land", "dwell:2000"], ["land", "scroll:25", "scroll:50"], ["land", "form:checkout"], ["land"]]);
  expect(rows[3]!.after).toEqual(["/shop", "/cart"]);
  expect(rows[3]!.next).toBeNull();
  expect(mlRows([pv(1, "/", [])], new Map())).toEqual([]);
});

test("reads a table whose conditions are keys", () => {
  const table = parsePredictionTable({
    method: "ml",
    trained_on: { split: "train", pageviews: 10 },
    cells: [{ route: "/", after: [], when: "scroll:50", n: 30, next: { "/shop": 0.7 } }],
  });
  expect(table?.cells[0]!.when).toEqual({ scroll: 50 });
  expect(parsePredictionTable({ method: "ml", trained_on: {}, cells: [{ route: "/", after: [], when: { scroll: 50 }, n: 1, next: {} }] })).toBeUndefined();
  expect(parsePredictionTable({ method: "nope", trained_on: {}, cells: [] })).toBeUndefined();
});
