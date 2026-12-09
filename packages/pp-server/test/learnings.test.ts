import type { Mapper } from "pp-sdk";
import { describe, expect, test } from "vitest";
import { compileMapper, pageViewsFromRows, synthesize } from "pp-core";
import { CounterPredictor, GraphPredictor } from "pp-predictors";
import { buildLearnings } from "../src/learnings";

const visit = (route: string, next: string | null, extra: { hovers?: string[]; areas?: string[] } = {}) => ({
  route,
  next_route: next,
  scroll_pct: 0,
  dwell_ms: 0,
  hovers: extra.hovers ?? [],
  areas: extra.areas ?? [],
  forms: [],
});

describe("buildLearnings", () => {
  test("reports page views, exits, and every candidate with its status per route", () => {
    const counter = new CounterPredictor();
    for (let i = 0; i < 40; i++) counter.add(visit("/", "/shop"));
    for (let i = 0; i < 12; i++) counter.add(visit("/", "/news", { hovers: ["/news"], areas: ["nav:00ff"] }));
    for (let i = 0; i < 8; i++) counter.add(visit("/", null, { hovers: ["/news"], areas: ["nav:00ff"] }));
    for (let i = 0; i < 40; i++) counter.add(visit("/", null));

    const report = buildLearnings(counter.table());
    const home = report.routes["/"]!;
    expect(report.pageviews).toBe(100);
    expect(home.pageviews).toBe(100);
    expect(home.exit_rate).toBe(0.48);
    expect(home.conditions.map((c) => [c.when, c.n, c.candidates.map((x) => [x.route, x.status])])).toEqual([
      ["land", 100, [["/shop", "rule"], ["/news", "below_threshold"]]],
      [{ area: "nav:00ff" }, 20, [["/news", "rule"]]],
      [{ hover: "/news" }, 20, [["/news", "rule"]]],
    ]);
    expect(report.mapper).toBeNull();
    expect(report.ml).toBeNull();
  });

  test("a graph table reports every history context, with same_as_backoff where the history changes nothing", () => {
    const graph = new GraphPredictor({ k: 1, alpha: 0 });
    const add = (history: string[], next: string | null, times: number) => {
      for (let i = 0; i < times; i++) graph.add({ ...visit("/b", next), history });
    };
    add(["/a"], "/c", 30);
    add(["/z"], "/c", 15);
    add(["/z"], "/d", 15);
    const report = buildLearnings(graph.table());
    expect(report.routes["/b"]!.pageviews).toBe(60);
    expect(report.routes["/b"]!.conditions.map((c) => [c.after, c.rule, c.candidates.map((x) => [x.route, x.status])])).toEqual([
      [[], true, [["/c", "rule"], ["/d", "rule"]]],
      [["/a"], true, [["/c", "rule"]]],
      [["/z"], false, [["/c", "same_as_backoff"], ["/d", "same_as_backoff"]]],
    ]);
  });

  test("the rule candidates are the served mapper's rules, and the ML mapper rides along", () => {
    const counter = new CounterPredictor();
    for (const pv of pageViewsFromRows(synthesize({ sessions: 1_500, now: new Date(Date.UTC(2026, 9, 1)) }))) counter.add(pv);
    const mapper = compileMapper(counter.table(), { version: 4 });
    const ml: Mapper = { ...mapper, version: 2, method: "ml" };
    const report = buildLearnings(counter.table(), { mapper, ml });
    expect(report.mapper).toEqual({ method: "counter", version: 4, pageviews: counter.pageviews });
    expect(report.ml).toEqual({ version: 2, routes: mapper.routes });
    for (const [route, r] of Object.entries(report.routes)) {
      const fromReport = r.conditions.flatMap((c) => c.candidates.filter((x) => x.status === "rule").map((x) => `${JSON.stringify(c.when)} ${x.route}`));
      const fromMapper = (mapper.routes[route] ?? []).flatMap((rule) => rule.prefetch.map((t) => `${JSON.stringify(rule.when)} ${t.route}`));
      expect(fromReport).toEqual(fromMapper);
    }
  });
});
