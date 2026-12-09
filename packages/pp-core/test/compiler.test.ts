import type { MapperCondition } from "pp-sdk";
import { describe, expect, test } from "vitest";
import { actionKey, actionShares, compileMapper, explainRoute } from "../src/compiler";
import type { PageView } from "../src/pageviews";
import { EXIT, type PredictionCell, type PredictionTable } from "../src/predictor";

const cell = (route: string, when: MapperCondition, n: number, next: Record<string, number>): PredictionCell => ({ route, after: [], when, n, next });

const table = (cells: PredictionCell[], pageviews = 100): PredictionTable => ({ method: "counter", trained_on: { pageviews }, cells });

const after = (cell: PredictionCell, history: string[]): PredictionCell => ({ ...cell, after: history });

const graphTable = (cells: PredictionCell[]): PredictionTable => ({ method: "graph", trained_on: { pageviews: 100, k: 2 }, cells });

describe("excludeExits", () => {
  const cart = cell("/cart", "land", 100, { "/checkout/payment": 0.13, "/shop": 0.49, [EXIT]: 0.38 });

  test("by default a target's probability counts exits", () => {
    expect(compileMapper(table([cart]), { version: 1 }).routes["/cart"]).toEqual([{ when: "land", prefetch: [{ route: "/shop", p: 0.49 }] }]);
  });

  test("with excludeExits a target is scored among the page views that went on", () => {
    expect(compileMapper(table([cart]), { version: 1 }, { excludeExits: true }).routes["/cart"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.79 }, { route: "/checkout/payment", p: 0.21 }] },
    ]);
  });
});

describe("actionThreshold", () => {
  const cart = cell("/cart", "land", 100, { "/shop": 0.18, "/checkout/payment": 0.13, [EXIT]: 0.69 });
  const shares = new Map([[actionKey("/cart", "/checkout/payment"), 0.9], [actionKey("/cart", "/shop"), 0.1]]);

  test("by default a target reached by a button needs the threshold too", () => {
    expect(compileMapper(table([cart]), { version: 1 }, { actionShares: shares }).routes["/cart"]).toBeUndefined();
  });

  test("a target mostly reached by a button or form gets the lower bar, a link target does not", () => {
    expect(compileMapper(table([cart]), { version: 1 }, { actionThreshold: 0.1, actionShares: shares }).routes["/cart"]).toEqual([
      { when: "land", prefetch: [{ route: "/checkout/payment", p: 0.13 }] },
    ]);
  });
});

describe("actionShares", () => {
  test("counts only navigations with a known trigger", () => {
    const pv = (trigger?: "click" | "programmatic" | "form") => ({ route: "/cart", next_route: "/checkout/payment", ...(trigger ? { trigger } : {}) }) as PageView;
    expect(actionShares([pv("programmatic"), pv("form"), pv("click"), pv()]).get(actionKey("/cart", "/checkout/payment"))).toBeCloseTo(2 / 3);
  });
});

describe("compileMapper with route history", () => {
  const land = cell("/items/[id]", "land", 100, { "/shop": 0.4, [EXIT]: 0.6 });

  test("a context with history becomes a rule only when its targets differ from its backoff's", () => {
    const mapper = compileMapper(
      graphTable([
        land,
        after(cell("/items/[id]", "land", 40, { "/search": 0.5, "/shop": 0.3, [EXIT]: 0.2 }), ["/search"]),
        after(cell("/items/[id]", "land", 30, { "/shop": 0.45, [EXIT]: 0.55 }), ["/home"]),
      ]),
      { version: 1 },
    );
    expect(mapper.method).toBe("graph");
    expect(mapper.routes["/items/[id]"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
      { when: "land", after: ["/search"], prefetch: [{ route: "/search", p: 0.5 }, { route: "/shop", p: 0.3 }] },
    ]);
  });

  test("a history whose targets all fall below the threshold emits an empty rule, which turns off the shorter one", () => {
    const mapper = compileMapper(graphTable([land, after(cell("/items/[id]", "land", 30, { "/shop": 0.1, [EXIT]: 0.9 }), ["/cart"])]), { version: 1 });
    expect(mapper.routes["/items/[id]"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
      { when: "land", after: ["/cart"], prefetch: [] },
    ]);
  });

  test("a history under min_support emits nothing, so the executor falls back to the shorter rule", () => {
    const reports = explainRoute([land, after(cell("/items/[id]", "land", 10, { "/x": 0.9 }), ["/cart"])]);
    expect(reports.map((r) => [r.after, r.rule, r.candidates.map((c) => c.status)])).toEqual([
      [[], true, ["rule"]],
      [["/cart"], false, ["low_support"]],
    ]);
  });

  test("a longer history backs off to the next shorter one, not straight to no history", () => {
    const reports = explainRoute([
      land,
      after(cell("/items/[id]", "land", 40, { "/search": 0.5 }), ["/search"]),
      after(cell("/items/[id]", "land", 25, { "/search": 0.6 }), ["/home", "/search"]),
    ]);
    expect(reports.map((r) => [r.after, r.rule, r.candidates.map((c) => [c.route, c.status])])).toEqual([
      [[], true, [["/shop", "rule"]]],
      [["/search"], true, [["/search", "rule"]]],
      [["/home", "/search"], false, [["/search", "same_as_backoff"]]],
    ]);
  });

  test("coverage is resolved under the context's own history", () => {
    const mapper = compileMapper(
      graphTable([
        land,
        after(cell("/items/[id]", "land", 40, { "/reviews": 0.5 }), ["/search"]),
        cell("/items/[id]", { scroll: 25 }, 50, { "/reviews": 0.6 }),
        after(cell("/items/[id]", { scroll: 25 }, 30, { "/reviews": 0.7 }), ["/search"]),
      ]),
      { version: 1 },
    );
    // After /search, the land rule already prefetched /reviews, so the scroll rule has nothing left and turns off the shorter one.
    expect(mapper.routes["/items/[id]"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
      { when: "land", after: ["/search"], prefetch: [{ route: "/reviews", p: 0.5 }] },
      { when: { scroll: 25 }, prefetch: [{ route: "/reviews", p: 0.6 }] },
      { when: { scroll: 25 }, after: ["/search"], prefetch: [] },
    ]);
  });
});

describe("compileMapper", () => {
  test("never prefetches the exit, however likely it is", () => {
    const mapper = compileMapper(table([cell("/", "land", 100, { [EXIT]: 0.7, "/shop": 0.3 })]), { version: 1 });
    expect(mapper.routes).toEqual({ "/": [{ when: "land", prefetch: [{ route: "/shop", p: 0.3 }] }] });
  });

  test("takes method and page views from the table, and emits routes sorted", () => {
    const mapper = compileMapper(
      { method: "ml", trained_on: { split: "train", pageviews: 42 }, cells: [cell("/z", "land", 50, { "/": 0.5 }), cell("/a", "land", 50, { "/": 0.5 })] },
      { version: 7 },
    );
    expect(mapper).toMatchObject({ version: 7, method: "ml", pageviews: 42, threshold: 0.2, min_support: 20 });
    expect(Object.keys(mapper.routes)).toEqual(["/a", "/z"]);
  });

  test("orders conditions land, scroll, dwell, areas, hovers regardless of table order", () => {
    const mapper = compileMapper(
      table([
        cell("/", { hover: "/h" }, 30, { "/h": 0.9 }),
        cell("/", { area: "nav:1" }, 30, { "/a": 0.9 }),
        cell("/", { dwell_ms: 2000 }, 30, { "/d": 0.9 }),
        cell("/", { scroll: 25 }, 30, { "/s": 0.9 }),
        cell("/", "land", 100, { "/l": 0.5 }),
      ]),
      { version: 1 },
    );
    expect(mapper.routes["/"]!.map((r) => r.when)).toEqual(["land", { scroll: 25 }, { dwell_ms: 2000 }, { area: "nav:1" }, { hover: "/h" }]);
  });
});

describe("explainRoute", () => {
  test("labels low support, threshold, coverage, and cap, and reports counts as p times n", () => {
    const reports = explainRoute(
      [
        cell("/", "land", 100, { "/a": 0.4, "/b": 0.3, "/c": 0.25, "/e": 0.05 }),
        cell("/", { scroll: 25 }, 40, { "/a": 0.5, "/f": 0.3 }),
        cell("/", { hover: "/g" }, 10, { "/g": 0.9 }),
      ],
      { maxTargets: 2 },
    );
    expect(reports.map((r) => [r.when, r.candidates.map((c) => [c.route, c.count, c.status])])).toEqual([
      ["land", [["/a", 40, "rule"], ["/b", 30, "rule"], ["/c", 25, "over_cap"], ["/e", 5, "below_threshold"]]],
      [{ scroll: 25 }, [["/a", 20, "covered"], ["/f", 12, "rule"]]],
      [{ hover: "/g" }, [["/g", 9, "low_support"]]],
    ]);
  });
});
