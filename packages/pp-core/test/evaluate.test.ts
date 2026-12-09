import type { Mapper } from "pp-sdk";
import { describe, expect, test } from "vitest";
import { LOG_LOSS_FLOOR, mapperPolicy, oraclePolicy, popularityPolicy, predictorMetrics, replay } from "../src/evaluate";
import type { PageView } from "../src/pageviews";
import { EXIT, type PredictionTable } from "../src/predictor";

function pv(route: string, next: string | null, extra: Partial<PageView> = {}): PageView {
  return {
    sid: "s",
    session_start: "2021-01-01T00:00:00.000Z",
    route,
    history: [],
    next_route: next,
    ...(next !== null ? { trigger: "click" as const } : {}),
    scroll_pct: 0,
    dwell_ms: 0,
    depth: 1,
    device: "desktop",
    hovers: [],
    areas: [],
    forms: [],
    ...extra,
  };
}

describe("predictorMetrics", () => {
  const table: PredictionTable = {
    method: "graph",
    trained_on: { pageviews: 10 },
    cells: [
      { route: "/", after: [], when: "land", n: 10, next: { "/a": 0.5, "/b": 0.25, [EXIT]: 0.25 } },
      { route: "/", after: ["/x"], when: "land", n: 10, next: { "/b": 0.8, [EXIT]: 0.2 } },
      { route: "/", after: [], when: { scroll: 25 }, n: 10, next: { "/c": 1 } },
    ],
  };

  test("uses the land cell with the longest matching history, exits included as an outcome", () => {
    const m = predictorMetrics(table, [pv("/", "/a"), pv("/", "/b", { history: ["/y", "/x"] }), pv("/", null)]);
    expect(m.log_loss).toBeCloseTo(-(Math.log(0.5) + Math.log(0.8) + Math.log(0.25)) / 3);
    expect(m.log_loss_navigations).toBeCloseTo(-(Math.log(0.5 / 0.75) + Math.log(0.8 / 0.8)) / 2);
    expect(m).toMatchObject({ method: "graph", contexts: 3, evaluated: 3, navigations: 2, top3: 1, unseen_routes: 0 });
  });

  test("an unseen route or target gets the floor probability and is a top-3 miss", () => {
    const m = predictorMetrics(table, [pv("/new", "/a"), pv("/", "/z")]);
    expect(m.log_loss).toBeCloseTo(-Math.log(LOG_LOSS_FLOOR));
    expect(m.top3).toBe(0);
    expect(m.unseen_routes).toBe(0.5);
  });
});

describe("replay", () => {
  const mapper: Mapper = {
    version: 1,
    method: "counter",
    threshold: 0.2,
    min_support: 20,
    pageviews: 100,
    routes: {
      "/cart": [
        { when: "land", prefetch: [{ route: "/products/[id]", p: 0.4 }] },
        { when: { form: "checkout" }, prefetch: [{ route: "/checkout/shipping", p: 0.9 }] },
      ],
      "/": [
        { when: "land", prefetch: [{ route: "/a", p: 0.5 }, { route: "/b", p: 0.3 }, { route: "/c", p: 0.25 }, { route: "/d", p: 0.2 }] },
        { when: "land", after: ["/x"], prefetch: [] },
      ],
    },
  };

  test("applies rules whose condition held, within the budget, and splits results by trigger", () => {
    const test = [
      pv("/cart", "/checkout/shipping", { forms: ["checkout"], trigger: "form" }),
      pv("/cart", "/checkout/shipping", { trigger: "form" }),
      pv("/", "/d"),
      pv("/", "/a", { history: ["/x"] }),
      pv("/", null),
    ];
    const policy = mapperPolicy(mapper);
    const routes = (p: typeof policy, v: PageView) => p(v).map((d) => d.route);
    expect(routes(policy, test[0]!)).toEqual(["/products/[id]", "/checkout/shipping"]);
    expect(routes(policy, test[2]!)).toEqual(["/a", "/b", "/c"]);
    expect(routes(policy, test[3]!)).toEqual([]);
    expect(routes(mapperPolicy(mapper, { maxPerPage: Infinity }), test[2]!)).toEqual(["/a", "/b", "/c", "/d"]);

    const m = replay("counter", policy, test);
    expect(m).toMatchObject({ policy: "counter", pageviews: 5, navigations: 4, prefetches: 2 + 1 + 3 + 0 + 3, hits: 1, recall: 0.25, coverage: 0.8 });
    expect(m.by_trigger.form).toMatchObject({ navigations: 2, hits: 1, prefetches: 3, recall: 0.5 });
    expect(m.by_trigger.click).toMatchObject({ navigations: 2, hits: 0, prefetches: 3 });
    expect(m.by_trigger.exit).toMatchObject({ navigations: 0, prefetches: 3 });
  });

  test("lead time runs from the firing of the earliest rule that named the next route to leaving the page", () => {
    const timed: Mapper = {
      ...mapper,
      routes: {
        "/cart": [
          { when: { dwell_ms: 2000 }, prefetch: [{ route: "/checkout/shipping", p: 0.5 }] },
          { when: { scroll: 50 }, prefetch: [{ route: "/checkout/shipping", p: 0.6 }] },
          { when: { form: "checkout" }, prefetch: [{ route: "/checkout/shipping", p: 0.9 }] },
        ],
      },
    };
    const test = [
      // The scroll at 1.5 s comes before the dwell rule at 2 s.
      pv("/cart", "/checkout/shipping", { dwell_ms: 6000, scroll_pct: 60, forms: ["checkout"], held_at: { "scroll:50": 1500, "form:checkout": 5000 }, trigger: "form" }),
      pv("/cart", "/checkout/shipping", { dwell_ms: 4000, forms: ["checkout"], held_at: { "form:checkout": 3500 }, trigger: "form" }),
      // No recorded times: the form rule's firing time is unknown, so this hit has no lead time.
      pv("/cart", "/checkout/shipping", { dwell_ms: 1000, forms: ["checkout"], trigger: "form" }),
    ];
    const policy = mapperPolicy(timed);
    expect(policy(test[0]!)).toEqual([{ route: "/checkout/shipping", at_ms: 1500 }]);
    expect(policy(test[1]!)).toEqual([{ route: "/checkout/shipping", at_ms: 2000 }]);
    const m = replay("counter", policy, test);
    expect(m.hits).toBe(3);
    expect(m.lead_ms).toEqual({ n: 2, p25: 2000, p50: 2000, p75: 4500 });
    expect(m.by_trigger.form!.lead_ms.n).toBe(2);
  });

  test("oracle and popularity reference policies", () => {
    const train = [pv("/", "/a"), pv("/", "/a"), pv("/a", "/b"), pv("/b", "/"), pv("/b", null)];
    expect(replay("oracle", oraclePolicy, train)).toMatchObject({ precision: 1, recall: 1, prefetches: 4 });
    const popular = popularityPolicy(train, 2);
    expect(popular(pv("/", null)).map((d) => d.route)).toEqual(["/a", "/b"]);
    expect(popular(pv("/a", null)).map((d) => d.route)).toEqual(["/", "/b"]);
    expect(replay("oracle", oraclePolicy, [pv("/", "/a", { dwell_ms: 800 })]).lead_ms).toEqual({ n: 1, p25: 800, p50: 800, p75: 800 });
  });
});
