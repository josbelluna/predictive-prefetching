import type { Mapper } from "pp-sdk";
import { describe, expect, test } from "vitest";
import { cellsByRoute, compileMapper, EXIT, explainRoute, pageViewsFromRows, sameRules, synthesize, type PredictionTable } from "pp-core";
import { CounterPredictor } from "../src/counter";

interface Visit {
  route: string;
  next: string | null;
  scroll?: number;
  dwell?: number;
  hovers?: string[];
  areas?: string[];
  forms?: string[];
}

const visit = (v: Visit) => ({
  route: v.route,
  next_route: v.next,
  scroll_pct: v.scroll ?? 0,
  dwell_ms: v.dwell ?? 0,
  hovers: v.hovers ?? [],
  areas: v.areas ?? [],
  forms: v.forms ?? [],
});

function counterOf(visits: [Visit, number][]): CounterPredictor {
  const counter = new CounterPredictor();
  for (const [v, times] of visits) {
    for (let i = 0; i < times; i++) counter.add(visit(v));
  }
  return counter;
}

describe("CounterPredictor", () => {
  test("counts each condition that held, with exits in the denominator", () => {
    const counter = counterOf([
      [{ route: "/", next: "/shop", scroll: 30 }, 2],
      [{ route: "/", next: null, scroll: 0 }, 1],
    ]);
    const cells = counter.cells.get("/")!;
    expect(cells.get("land")).toEqual({ n: 3, next: new Map([["/shop", 2]]) });
    expect(cells.get("scroll:25")).toEqual({ n: 2, next: new Map([["/shop", 2]]) });
    expect(cells.has("scroll:50")).toBe(false);
    expect(counter.pageviews).toBe(3);
    expect(counter.dirty).toBe(true);
  });

  test("its table has one cell per route and condition, with no history and exits as a next route", () => {
    const counter = counterOf([
      [{ route: "/", next: "/shop", scroll: 30 }, 2],
      [{ route: "/", next: null, scroll: 0 }, 1],
      [{ route: "/shop", next: "/" }, 1],
    ]);
    expect(counter.table()).toEqual<PredictionTable>({
      method: "counter",
      trained_on: { pageviews: 4 },
      cells: [
        { route: "/", after: [], when: "land", n: 3, next: { "/shop": 2 / 3, [EXIT]: 1 / 3 } },
        { route: "/", after: [], when: { scroll: 25 }, n: 2, next: { "/shop": 1 } },
        { route: "/shop", after: [], when: "land", n: 1, next: { "/": 1 } },
      ],
    });
  });
});

describe("compileMapper of the counter table", () => {
  test("emits land, scroll, and dwell rules from counts", () => {
    const counter = counterOf([
      // 100 product page views: only users who scroll go to the cart (15 of 100 overall, 15 of 50 who scrolled).
      [{ route: "/products/[id]", next: "/products/[id]", scroll: 10 }, 30],
      [{ route: "/products/[id]", next: null, scroll: 10 }, 20],
      [{ route: "/products/[id]", next: "/cart", scroll: 80 }, 15],
      [{ route: "/products/[id]", next: "/products/[id]", scroll: 80 }, 10],
      [{ route: "/products/[id]", next: null, scroll: 80 }, 25],
      // 140 docs page views: readers who stay go to the next page (20 of 140 overall, 20 of 50 who stayed 2 s).
      [{ route: "/docs/[section]/[page]", next: "/docs/[section]/[page]", dwell: 40_000 }, 20],
      [{ route: "/docs/[section]/[page]", next: null, dwell: 5_000 }, 30],
      [{ route: "/docs/[section]/[page]", next: null, dwell: 1_000 }, 90],
    ]);
    expect(compileMapper(counter.table(), { version: 3 })).toEqual<Mapper>({
      version: 3,
      method: "counter",
      threshold: 0.2,
      min_support: 20,
      pageviews: 240,
      routes: {
        "/docs/[section]/[page]": [{ when: { dwell_ms: 2_000 }, prefetch: [{ route: "/docs/[section]/[page]", p: 0.4 }] }],
        "/products/[id]": [
          { when: "land", prefetch: [{ route: "/products/[id]", p: 0.4 }] },
          { when: { scroll: 25 }, prefetch: [{ route: "/cart", p: 0.3 }] },
        ],
      },
    });
  });

  test("a scroll rule keeps only targets the land rule and lower scroll rules do not cover", () => {
    const counter = counterOf([
      [{ route: "/", next: "/shop", scroll: 0 }, 30],
      [{ route: "/", next: null, scroll: 0 }, 50],
      [{ route: "/", next: "/shop", scroll: 60 }, 10],
      [{ route: "/", next: "/products/[id]", scroll: 60 }, 10],
    ]);
    // land: /shop 40/100. scroll 25 and 50: /shop 10/20 (covered), /products/[id] 10/20.
    expect(compileMapper(counter.table(), { version: 1 }).routes["/"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
      { when: { scroll: 25 }, prefetch: [{ route: "/products/[id]", p: 0.5 }] },
    ]);
  });

  test("conditions under min_support get no rule, and targets under the threshold are dropped", () => {
    const counter = counterOf([
      [{ route: "/cart", next: "/checkout/[step]" }, 19],
      [{ route: "/news", next: "/news/[category]" }, 15],
      [{ route: "/news", next: "/" }, 5],
      [{ route: "/news", next: null }, 80],
    ]);
    const mapper = compileMapper(counter.table(), { version: 1 });
    expect(mapper.routes["/cart"]).toBeUndefined();
    expect(mapper.routes["/news"]).toBeUndefined();
    expect(compileMapper(counter.table(), { version: 1 }, { threshold: 0.1, minSupport: 10 }).routes).toEqual({
      "/cart": [{ when: "land", prefetch: [{ route: "/checkout/[step]", p: 1 }] }],
      "/news": [{ when: "land", prefetch: [{ route: "/news/[category]", p: 0.15 }] }],
    });
  });

  test("at most maxTargets targets, highest p first, ties by route", () => {
    const counter = counterOf([
      [{ route: "/", next: "/a" }, 10],
      [{ route: "/", next: "/b" }, 10],
      [{ route: "/", next: "/c" }, 20],
      [{ route: "/", next: "/d" }, 10],
    ]);
    expect(compileMapper(counter.table(), { version: 1 }, { maxTargets: 2 }).routes["/"]![0]!.prefetch).toEqual([
      { route: "/c", p: 0.4 },
      { route: "/a", p: 0.2 },
    ]);
  });

  test("sameRules ignores version and size", () => {
    const counter = counterOf([[{ route: "/", next: "/shop" }, 30]]);
    const a = compileMapper(counter.table(), { version: 1 });
    counter.add(visit({ route: "/", next: "/shop" }));
    const b = compileMapper(counter.table(), { version: 2 });
    expect(sameRules(a, b)).toBe(true);
    expect(sameRules(undefined, b)).toBe(false);
  });

  test("a hover rule appears only for links whose hovers usually turn into clicks", () => {
    const counter = counterOf([
      // 100 home page views: /news is only 10% on landing, but 12 of the 20 users who hover it go there.
      [{ route: "/", next: "/news", hovers: ["/news"] }, 12],
      [{ route: "/", next: null, hovers: ["/news"] }, 8],
      // /docs is hovered often but rarely clicked.
      [{ route: "/", next: "/docs", hovers: ["/docs"] }, 2],
      [{ route: "/", next: null, hovers: ["/docs"] }, 28],
      [{ route: "/", next: "/shop" }, 40],
      [{ route: "/", next: null }, 10],
    ]);
    expect(compileMapper(counter.table(), { version: 1 }).routes["/"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
      { when: { hover: "/news" }, prefetch: [{ route: "/news", p: 0.6 }] },
    ]);
  });

  test("area and hover rules drop land targets but not targets of scroll or dwell rules", () => {
    const counter = counterOf([
      [{ route: "/", next: "/shop" }, 40],
      [{ route: "/", next: "/x", scroll: 60, areas: ["aside:1234"] }, 20],
      [{ route: "/", next: "/shop", scroll: 60, areas: ["aside:1234"] }, 10],
      [{ route: "/", next: null }, 60],
    ]);
    // land: /shop 50/130, /x 20/130 (below threshold). scroll 25 and the area: /x 20/30, /shop 10/30 (covered by land).
    expect(compileMapper(counter.table(), { version: 1 }).routes["/"]).toEqual([
      { when: "land", prefetch: [{ route: "/shop", p: 0.38 }] },
      { when: { scroll: 25 }, prefetch: [{ route: "/x", p: 0.67 }] },
      { when: { area: "aside:1234" }, prefetch: [{ route: "/x", p: 0.67 }] },
    ]);
  });

  test("a form rule predicts where users who start the form go", () => {
    const counter = counterOf([
      [{ route: "/cart", next: "/checkout/[step]", forms: ["/checkout/[step]"] }, 25],
      [{ route: "/cart", next: null, forms: ["/checkout/[step]"] }, 5],
      [{ route: "/cart", next: "/products/[id]", hovers: ["/products/[id]"] }, 40],
      [{ route: "/cart", next: null }, 80],
    ]);
    // land: /products/[id] 40/150, /checkout/[step] 25/150 (below threshold). The hover rule's only target is covered by land.
    expect(compileMapper(counter.table(), { version: 1 }).routes["/cart"]).toEqual([
      { when: "land", prefetch: [{ route: "/products/[id]", p: 0.27 }] },
      { when: { form: "/checkout/[step]" }, prefetch: [{ route: "/checkout/[step]", p: 0.83 }] },
    ]);
  });
});

describe("explainRoute", () => {
  test("labels every candidate: rule, over_cap, below_threshold, low_support, covered", () => {
    const counter = counterOf([
      [{ route: "/", next: "/a", hovers: ["/a"] }, 10],
      [{ route: "/", next: "/a" }, 30],
      [{ route: "/", next: "/b", hovers: ["/b"] }, 25],
      [{ route: "/", next: "/b" }, 5],
      [{ route: "/", next: "/c" }, 25],
      [{ route: "/", next: "/e" }, 5],
    ]);
    const statuses = explainRoute(cellsByRoute(counter.table()).get("/")!, { maxTargets: 2 }).map((r) => ({
      when: r.when,
      n: r.n,
      candidates: r.candidates.map((c) => [c.route, c.status]),
    }));
    expect(statuses).toEqual([
      { when: "land", n: 100, candidates: [["/a", "rule"], ["/b", "rule"], ["/c", "over_cap"], ["/e", "below_threshold"]] },
      { when: { hover: "/a" }, n: 10, candidates: [["/a", "low_support"]] },
      { when: { hover: "/b" }, n: 25, candidates: [["/b", "covered"]] },
    ]);
  });

  test("on synthetic sessions, the rule candidates are exactly the mapper's rules, including area, hover, and form rules", () => {
    const counter = new CounterPredictor();
    for (const pv of pageViewsFromRows(synthesize({ sessions: 1_500, now: new Date(Date.UTC(2026, 9, 1)) }))) counter.add(pv);
    const mapper = compileMapper(counter.table(), { version: 1 });
    for (const [route, cells] of cellsByRoute(counter.table())) {
      const fromReport = explainRoute(cells)
        .map((r) => ({ when: r.when, prefetch: r.candidates.filter((c) => c.status === "rule").map((c) => c.route) }))
        .filter((r) => r.prefetch.length > 0);
      const fromMapper = (mapper.routes[route] ?? []).map((r) => ({ when: r.when, prefetch: r.prefetch.map((t) => t.route) }));
      expect(fromReport).toEqual(fromMapper);
    }
    const kinds = new Set(Object.values(mapper.routes).flatMap((rules) => rules.map((r) => (r.when === "land" ? "land" : Object.keys(r.when)[0]))));
    expect([...kinds].sort()).toEqual(["area", "dwell_ms", "form", "hover", "land", "scroll"]);
  });
});
