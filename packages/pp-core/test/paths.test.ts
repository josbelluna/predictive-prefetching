import { describe, expect, test } from "vitest";
import type { PageView } from "../src/pageviews";
import { chiSquared, choiceOf, pathOfChoice, pathReport } from "../src/paths";

const MAKE = "/cars/[make]";
const YEAR = "/cars/[make]/[year]";

let sessions = 0;
/** `n` sessions of one step each, from `path` to `next`, starting after all earlier ones. */
function steps(n: number, path: string, next: string): PageView[] {
  return Array.from({ length: n }, () => {
    const i = sessions++;
    return {
      sid: `s${String(i).padStart(5, "0")}`,
      session_start: new Date(Date.UTC(2026, 0, 1) + i * 1_000).toISOString(),
      route: MAKE,
      path,
      history: [],
      next_route: YEAR,
      next_path: next,
      scroll_pct: 0,
      dwell_ms: 0,
      depth: 1,
      device: "desktop",
      hovers: [],
      areas: [],
      forms: [],
    };
  });
}

/** Repeat a block of page views so each session split sees the same mix. */
const interleave = (blocks: (() => PageView[])[], rounds: number) =>
  Array.from({ length: rounds }, () => blocks.flatMap((b) => b())).flat();

describe("choices", () => {
  test("are the next template plus the parameters not carried over from the current page", () => {
    expect(choiceOf(MAKE, "/cars/honda", YEAR, "/cars/honda/2020")).toBe(`${YEAR} year=2020`);
    expect(choiceOf(MAKE, "/cars/tesla", YEAR, "/cars/tesla/2020")).toBe(`${YEAR} year=2020`);
    expect(choiceOf(MAKE, "/cars/honda", YEAR, "/cars/toyota/2020")).toBe(`${YEAR} make=toyota year=2020`);
    expect(choiceOf(YEAR, "/cars/honda/2020", MAKE, "/cars/honda")).toBe(MAKE);
    expect(choiceOf(MAKE, "/cars/honda", "/", "/")).toBe("/");
  });

  test("name a pathname again from any page of the template", () => {
    expect(pathOfChoice(MAKE, "/cars/tesla", `${YEAR} year=2020`)).toBe("/cars/tesla/2020");
    expect(pathOfChoice("/", "/", `${YEAR} year=2020`)).toBeUndefined();
  });
});

test("chiSquared matches a worked 2x2 example", () => {
  // [[10, 20], [30, 40]]: chi2 = 0.794, df = 1, p = 0.373.
  const result = chiSquared([
    [10, 20],
    [30, 40],
  ]);
  expect(result.chi2).toBeCloseTo(0.794, 3);
  expect(result.df).toBe(1);
  expect(result.p_value).toBeCloseTo(0.373, 3);
  expect(chiSquared([[50, 0], [0, 50]]).cramers_v).toBe(1);
  expect(chiSquared([[50, 0], [0, 50]]).p_value).toBeLessThan(1e-20);
});

describe("pathReport", () => {
  // Honda visitors mostly pick 2015, Tesla visitors 2022; the pooled favourite is 2015.
  const pageviews = interleave(
    [
      () => steps(6, "/cars/honda", "/cars/honda/2015"),
      () => steps(2, "/cars/honda", "/cars/honda/2016"),
      () => steps(1, "/cars/honda", "/cars/honda/2022"),
      () => steps(4, "/cars/tesla", "/cars/tesla/2022"),
      () => steps(1, "/cars/tesla", "/cars/tesla/2015"),
    ],
    20,
  );
  const report = pathReport(pageviews, { minSupport: 20 });

  test("finds that pages of one template lead to different choices", () => {
    expect(report.with_paths).toBe(pageviews.length);
    const [cars] = report.routes;
    expect(cars).toMatchObject({ route: MAKE, pages: 2, pooled_top: `${YEAR} year=2015`, pages_with_other_top: 1 });
    expect(cars!.top_pages.map((p) => [p.path, p.top_choice])).toEqual([
      ["/cars/honda", `${YEAR} year=2015`],
      ["/cars/tesla", `${YEAR} year=2022`],
    ]);
    expect(cars!.p_value).toBeLessThan(1e-6);
    expect(cars!.cramers_v).toBeGreaterThan(0.5);
  });

  test("reports how much of a page's traffic to a template goes to its top pathnames", () => {
    expect(report.concentration[0]).toMatchObject({
      path: "/cars/honda",
      next_route: YEAR,
      views: 180,
      distinct_paths: 3,
      top1_share: 0.667,
      top2_share: 0.889,
    });
  });

  test("per-page rules predict the exact pathname where the pooled rule cannot", () => {
    const { hit_rate } = report;
    expect(hit_rate.template).toBe(1);
    // Pooled: 2015 everywhere, right for 6 of 9 Honda and 1 of 5 Tesla page views.
    expect(hit_rate.pooled_at1).toBeCloseTo(7 / 14, 1);
    // Per page: 2015 on Honda, 2022 on Tesla.
    expect(hit_rate.per_page_at1).toBeCloseTo(10 / 14, 1);
    expect(hit_rate.per_page_coverage).toBe(1);
  });

  test("ignores page views without paths, and pages below the minimum support", () => {
    const old = steps(30, "/cars/honda", "/cars/honda/2015").map(({ path: _p, next_path: _n, ...pv }) => pv);
    const thin = pathReport([...old, ...steps(5, "/cars/kia", "/cars/kia/2019")], { minSupport: 20 });
    expect(thin.with_paths).toBe(5);
    expect(thin.routes).toEqual([]);
    expect(thin.concentration).toEqual([]);
  });
});
