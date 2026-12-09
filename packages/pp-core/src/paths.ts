import { fillTemplate, templateParams, type Route } from "pp-sdk";
import { assignSplits, type PageView } from "./pageviews";

/**
 * Whether the concrete page matters, not just its template, measured on page
 * views that carry `path` and `next_path`:
 *
 * - `routes`: whether pages of one template (`/cars/honda`, `/cars/tesla`)
 *   lead to different choices. A choice is the next template plus the
 *   parameter values not carried over from the current page, so
 *   `/cars/honda` to `/cars/honda/2020` and `/cars/tesla` to
 *   `/cars/tesla/2020` are the same choice, `year=2020`.
 * - `concentration`: on one page, how much of the traffic to a template goes
 *   to its one or two most visited pathnames.
 * - `hit_rate`: trained on the train split and scored on the test split, how
 *   often the next template, and the exact next pathname, is predicted.
 */

export interface PathReportOptions {
  /** Page views a page (or a page and next template) needs to be reported on. Default 20. */
  minSupport?: number;
  /** Rows kept per list, most viewed first. Default 50. */
  maxRows?: number;
}

export interface PageChoices {
  path: string;
  views: number;
  top_choice: string;
  top_share: number;
}

export interface RouteDifference {
  route: Route;
  /** Pages of this template with at least `min_support` page views that went on to another page. */
  pages: number;
  views: number;
  /** The most common choice over every page of the template. */
  pooled_top: string;
  /** Pages whose own most common choice is not `pooled_top`. */
  pages_with_other_top: number;
  /** Chi-squared test of independence of page and choice; choices rarer than `min_support` are merged. */
  chi2: number;
  df: number;
  p_value: number;
  /** Effect size: 0 when every page has the same distribution, 1 when the page determines the choice. */
  cramers_v: number;
  top_pages: PageChoices[];
}

export interface Concentration {
  path: string;
  route: Route;
  next_route: Route;
  views: number;
  /** Distinct next pathnames seen, a lower bound on the links to that template. */
  distinct_paths: number;
  top1_share: number;
  top2_share: number;
  top_paths: { path: string; share: number }[];
}

export interface HitRate {
  /** Test page views that went on to another page, with both paths known. */
  evaluated: number;
  /** The route's most common next template is the next template (what template-level replay counts). */
  template: number;
  /** The route's most common choices, filled in with the current page's parameters, give the next pathname. */
  pooled_at1: number;
  pooled_at2: number;
  /** The page's own most common next pathnames, or the pooled ones when the page has under `min_support` training page views. */
  per_page_at1: number;
  per_page_at2: number;
  /** Share of evaluated page views whose page had its own rule. */
  per_page_coverage: number;
}

export interface PathReport {
  min_support: number;
  pageviews: number;
  /** Page views that went on to another page, with both paths known. */
  with_paths: number;
  routes: RouteDifference[];
  concentration: Concentration[];
  concentration_summary: { rows: number; mean_top1_share: number; mean_top2_share: number };
  hit_rate: HitRate;
}

interface Step {
  sid: string;
  route: Route;
  path: string;
  next_route: Route;
  next_path: string;
  choice: string;
}

const OTHER = "(other)";

export function pathReport(pageviews: readonly PageView[], options: PathReportOptions = {}): PathReport {
  const minSupport = options.minSupport ?? 20;
  const maxRows = options.maxRows ?? 50;
  const steps = pageviews.flatMap((pv) => {
    const step = toStep(pv);
    return step ? [step] : [];
  });
  const concentration = concentrationOf(steps, minSupport, maxRows);
  const weight = concentration.reduce((sum, c) => sum + c.views, 0);
  return {
    min_support: minSupport,
    pageviews: pageviews.length,
    with_paths: steps.length,
    routes: routeDifferences(steps, minSupport, maxRows),
    concentration,
    concentration_summary: {
      rows: concentration.length,
      mean_top1_share: weight ? round3(concentration.reduce((sum, c) => sum + c.top1_share * c.views, 0) / weight) : 0,
      mean_top2_share: weight ? round3(concentration.reduce((sum, c) => sum + c.top2_share * c.views, 0) / weight) : 0,
    },
    hit_rate: hitRate(steps, assignSplits(pageviews), minSupport),
  };
}

function toStep(pv: PageView): Step | undefined {
  if (pv.path === undefined || pv.next_route === null || pv.next_path === undefined) return undefined;
  const choice = choiceOf(pv.route, pv.path, pv.next_route, pv.next_path);
  if (choice === undefined) return undefined;
  return { sid: pv.sid, route: pv.route, path: pv.path, next_route: pv.next_route, next_path: pv.next_path, choice };
}

/** The next template and the parameters whose values are not the current page's, as `<template> name=value ...`. */
export function choiceOf(route: Route, path: string, nextRoute: Route, nextPath: string): string | undefined {
  const current = templateParams(route, path) ?? {};
  const next = templateParams(nextRoute, nextPath);
  if (next === undefined) return undefined;
  const own = Object.keys(next)
    .filter((name) => current[name] !== next[name])
    .sort()
    .map((name) => `${name}=${next[name]}`);
  return [nextRoute, ...own].join(" ");
}

/** The pathname a choice names from a page, or `undefined` if the page lacks a parameter the choice leaves out. */
export function pathOfChoice(route: Route, path: string, choice: string): string | undefined {
  const [nextRoute, ...own] = choice.split(" ");
  const params: Record<string, string> = { ...(templateParams(route, path) ?? {}) };
  for (const pair of own) {
    const eq = pair.indexOf("=");
    params[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return fillTemplate(nextRoute!, params);
}

function routeDifferences(steps: readonly Step[], minSupport: number, maxRows: number): RouteDifference[] {
  const out: RouteDifference[] = [];
  for (const [route, ofRoute] of groupBy(steps, (s) => s.route)) {
    const pages = [...groupBy(ofRoute, (s) => s.path)].filter(([, list]) => list.length >= minSupport);
    if (pages.length < 2) continue;
    const pooledTop = ranked(countBy(ofRoute, (s) => s.choice))[0]![0];

    const kept = pages.flatMap(([, list]) => list);
    const totals = countBy(kept, (s) => s.choice);
    const column = (choice: string) => ((totals.get(choice) ?? 0) >= minSupport ? choice : OTHER);
    const columns = [...new Set(kept.map((s) => column(s.choice)))];
    const table = pages.map(([, list]) => {
      const counts = countBy(list, (s) => column(s.choice));
      return columns.map((c) => counts.get(c) ?? 0);
    });
    const test = chiSquared(table);

    const pageRows = pages
      .map(([path, list]): PageChoices => {
        const [top, n] = ranked(countBy(list, (s) => s.choice))[0]!;
        return { path, views: list.length, top_choice: top, top_share: round3(n / list.length) };
      })
      .sort((a, b) => b.views - a.views || (a.path < b.path ? -1 : 1));
    out.push({
      route,
      pages: pages.length,
      views: kept.length,
      pooled_top: pooledTop,
      pages_with_other_top: pageRows.filter((p) => p.top_choice !== pooledTop).length,
      ...test,
      top_pages: pageRows.slice(0, maxRows),
    });
  }
  return out.sort((a, b) => b.views - a.views);
}

function concentrationOf(steps: readonly Step[], minSupport: number, maxRows: number): Concentration[] {
  const out: Concentration[] = [];
  for (const list of groupBy(steps, (s) => `${s.path}\n${s.next_route}`).values()) {
    if (list.length < minSupport) continue;
    const top = ranked(countBy(list, (s) => s.next_path));
    if (top.length < 2) continue;
    const share = (n: number) => round3(n / list.length);
    out.push({
      path: list[0]!.path,
      route: list[0]!.route,
      next_route: list[0]!.next_route,
      views: list.length,
      distinct_paths: top.length,
      top1_share: share(top[0]![1]),
      top2_share: share(top[0]![1] + top[1]![1]),
      top_paths: top.slice(0, 3).map(([path, n]) => ({ path, share: share(n) })),
    });
  }
  return out.sort((a, b) => b.views - a.views || (a.path < b.path ? -1 : 1)).slice(0, maxRows);
}

function hitRate(steps: readonly Step[], splits: ReadonlyMap<string, string>, minSupport: number): HitRate {
  const train = steps.filter((s) => splits.get(s.sid) === "train");
  const test = steps.filter((s) => splits.get(s.sid) === "test");
  const topTemplate = new Map<Route, Route>();
  const pooled = new Map<Route, string[]>();
  for (const [route, list] of groupBy(train, (s) => s.route)) {
    topTemplate.set(route, ranked(countBy(list, (s) => s.next_route))[0]![0]);
    pooled.set(route, ranked(countBy(list, (s) => s.choice)).slice(0, 2).map(([c]) => c));
  }
  const perPage = new Map<string, string[]>();
  for (const [path, list] of groupBy(train, (s) => s.path)) {
    if (list.length >= minSupport) perPage.set(path, ranked(countBy(list, (s) => s.next_path)).slice(0, 2).map(([p]) => p));
  }

  let template = 0;
  let pooled1 = 0;
  let pooled2 = 0;
  let page1 = 0;
  let page2 = 0;
  let covered = 0;
  for (const s of test) {
    if (topTemplate.get(s.route) === s.next_route) template++;
    const fromPool = (pooled.get(s.route) ?? []).map((c) => pathOfChoice(s.route, s.path, c));
    if (fromPool[0] === s.next_path) pooled1++;
    if (fromPool.includes(s.next_path)) pooled2++;
    const own = perPage.get(s.path);
    if (own) covered++;
    const guesses = own ?? fromPool;
    if (guesses[0] === s.next_path) page1++;
    if (guesses.slice(0, 2).includes(s.next_path)) page2++;
  }
  const rate = (n: number) => (test.length ? round3(n / test.length) : 0);
  return {
    evaluated: test.length,
    template: rate(template),
    pooled_at1: rate(pooled1),
    pooled_at2: rate(pooled2),
    per_page_at1: rate(page1),
    per_page_at2: rate(page2),
    per_page_coverage: rate(covered),
  };
}

/** Pearson's chi-squared test of independence on a contingency table of counts. */
export function chiSquared(table: readonly number[][]): { chi2: number; df: number; p_value: number; cramers_v: number } {
  const rows = table.map((r) => r.reduce((a, b) => a + b, 0));
  const cols = table[0]?.map((_, j) => table.reduce((sum, r) => sum + r[j]!, 0)) ?? [];
  const n = rows.reduce((a, b) => a + b, 0);
  let chi2 = 0;
  table.forEach((r, i) =>
    r.forEach((observed, j) => {
      const expected = (rows[i]! * cols[j]!) / n;
      if (expected > 0) chi2 += (observed - expected) ** 2 / expected;
    }),
  );
  const df = (rows.length - 1) * (cols.length - 1);
  const k = Math.min(rows.length, cols.length) - 1;
  return {
    chi2: round3(chi2),
    df,
    p_value: df > 0 ? upperGammaRatio(df / 2, chi2 / 2) : 1,
    cramers_v: k > 0 && n > 0 ? round3(Math.sqrt(chi2 / (n * k))) : 0,
  };
}

/** Regularized upper incomplete gamma Q(a, x), the chi-squared tail (Numerical Recipes, Section 6.2). */
function upperGammaRatio(a: number, x: number): number {
  if (x <= 0) return 1;
  const lnPrefix = a * Math.log(x) - x - lnGamma(a);
  if (x < a + 1) {
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n < 500 && Math.abs(term) > Math.abs(sum) * 1e-15; n++) {
      term *= x / (a + n);
      sum += term;
    }
    return Math.max(0, 1 - sum * Math.exp(lnPrefix));
  }
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-15) break;
  }
  return Math.min(1, Math.exp(lnPrefix) * h);
}

/** Lanczos approximation (g = 7, n = 9). */
function lnGamma(z: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
    12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = c[0]!;
  for (let i = 1; i < 9; i++) x += c[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const item of items) {
    const k = key(item);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

/** Most common first; ties by key, so reports are deterministic. */
function ranked(counts: ReadonlyMap<string, number>): [string, number][] {
  return [...counts].sort(([ka, a], [kb, b]) => b - a || (ka < kb ? -1 : ka > kb ? 1 : 0));
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
