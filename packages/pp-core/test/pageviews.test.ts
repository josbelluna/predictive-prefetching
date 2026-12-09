import { describe, expect, test } from "vitest";
import { assignSplits, PageViewBuilder, pageViewsFromRows, type PageView, type StoredEvent } from "../src/pageviews";

const at = (ms: number) => new Date(Date.UTC(2026, 9, 1) + ms).toISOString();

function session(sid: string, startMs: number, events: Record<string, unknown>[]): StoredEvent[] {
  return events.map(
    (e, seq) =>
      ({ v: 2, site: "demo", sid, device: "desktop", received_at: at(startMs + (e.t as number)), seq, ...e }) as unknown as StoredEvent,
  );
}

const pageview = (t: number, route: string, prev: string | null) => ({ t, type: "pageview", route, prev_route: prev, nav_type: "push" });
const scroll = (t: number, route: string, depth_pct: number) => ({ t, type: "scroll", route, depth_pct });
const navigation = (t: number, route: string, to: string) => ({
  t,
  type: "navigation",
  route,
  to_route: to,
  trigger: "click",
  was_prefetched: false,
  latency_ms: 50,
});

describe("pageViewsFromRows", () => {
  test("dwell runs to the navigation (or the last event), scroll is the deepest seen with when each threshold was crossed, and the last page is an exit", () => {
    const rows = session("a", 0, [
      pageview(0, "/", null),
      scroll(100, "/", 30),
      scroll(900, "/", 60),
      navigation(4_000, "/", "/products/[id]"),
      pageview(4_050, "/products/[id]", "/"),
      scroll(4_100, "/products/[id]", 10),
      scroll(9_050, "/products/[id]", 10),
    ]);
    expect(pageViewsFromRows(rows)).toEqual<PageView[]>([
      {
        sid: "a",
        session_start: at(0),
        route: "/",
        history: [],
        next_route: "/products/[id]",
        trigger: "click",
        scroll_pct: 60,
        dwell_ms: 4_000,
        depth: 1,
        device: "desktop",
        hovers: [],
        areas: [],
        forms: [],
        held_at: { "scroll:25": 100, "scroll:50": 900 },
      },
      {
        sid: "a",
        session_start: at(0),
        route: "/products/[id]",
        history: ["/"],
        next_route: null,
        scroll_pct: 10,
        dwell_ms: 5_000,
        depth: 2,
        device: "desktop",
        hovers: [],
        areas: [],
        forms: [],
      },
    ]);
  });

  test("rows are replayed in seq order, so late navigation events still count", () => {
    const rows = session("a", 0, [
      pageview(0, "/", null),
      navigation(2_000, "/", "/cart"),
      pageview(2_100, "/cart", "/"),
    ]);
    const shuffled = [rows[2]!, rows[0]!, rows[1]!];
    expect(pageViewsFromRows(shuffled)[0]).toMatchObject({ route: "/", next_route: "/cart", dwell_ms: 2_000 });
  });

  test("hovers and areas count only above their minimum rest", () => {
    const rows = session("a", 0, [
      pageview(0, "/", null),
      { t: 500, type: "hover", route: "/", target_route: "/docs", dwell_ms: 99 },
      { t: 600, type: "hover", route: "/", target_route: "/cart", dwell_ms: 100 },
      { t: 700, type: "hover", route: "/", target_route: "/cart", dwell_ms: 400 },
      { t: 800, type: "area", route: "/", group: "nav:00ff", dwell_ms: 300 },
      { t: 900, type: "area", route: "/", group: "main:0abc", dwell_ms: 299 },
      navigation(1_000, "/", "/cart"),
      pageview(1_050, "/cart", "/"),
    ]);
    // A rule fires once the rest reaches its minimum: the 100 ms hover ending at 600 started at 500.
    expect(pageViewsFromRows(rows)[0]).toMatchObject({
      hovers: ["/cart"],
      areas: ["nav:00ff"],
      held_at: { "area:nav:00ff": 800, "hover:/cart": 600 },
    });
  });

  test("forms are the page's distinct form IDs, sorted", () => {
    const rows = session("a", 0, [
      pageview(0, "/", null),
      { t: 100, type: "form", route: "/", form: "quote" },
      { t: 200, type: "form", route: "/", form: "/checkout/[step]" },
      { t: 300, type: "form", route: "/", form: "quote" },
      pageview(1_000, "/cart", "/"),
    ]);
    expect(pageViewsFromRows(rows).map((pv) => pv.forms)).toEqual([["/checkout/[step]", "quote"], []]);
    expect(pageViewsFromRows(rows)[0]!.held_at).toEqual({ "form:/checkout/[step]": 200, "form:quote": 100 });
  });

  test("without a navigation event, dwell runs to the next page view", () => {
    const rows = session("a", 0, [pageview(0, "/", null), pageview(3_000, "/cart", "/")]);
    expect(pageViewsFromRows(rows)[0]).toMatchObject({ next_route: "/cart", dwell_ms: 3_000 });
  });

  test("each page view carries its path and the next page view's path, when the client sent them", () => {
    const rows = session("a", 0, [
      { ...pageview(0, "/shop/[category]", null), path: "/shop/hats" },
      { ...pageview(1_000, "/products/[id]", "/shop/[category]"), path: "/products/7" },
      pageview(2_000, "/cart", "/products/[id]"),
    ]);
    expect(pageViewsFromRows(rows).map(({ path, next_path }) => ({ path, next_path }))).toEqual([
      { path: "/shop/hats", next_path: "/products/7" },
      { path: "/products/7", next_path: undefined },
      { path: undefined, next_path: undefined },
    ]);
  });

  test("history holds the session's last three routes, most recent last, whatever the client sent as prev_route", () => {
    const routes = ["/", "/shop", "/shop/[category]", "/products/[id]", "/cart"];
    const rows = session("a", 0, routes.map((route, i) => pageview(i * 1_000, route, null)));
    expect(pageViewsFromRows(rows).map((pv) => pv.history)).toEqual([
      [],
      ["/"],
      ["/", "/shop"],
      ["/", "/shop", "/shop/[category]"],
      ["/shop", "/shop/[category]", "/products/[id]"],
    ]);
  });
});

describe("PageViewBuilder.closeIdle", () => {
  test("closes only sessions idle for the timeout", () => {
    const out: PageView[] = [];
    const builder = new PageViewBuilder((pv) => out.push(pv));
    for (const row of session("old", 0, [pageview(0, "/", null), scroll(500, "/", 40)])) builder.add(row);
    for (const row of session("new", 50 * 60_000, [pageview(0, "/cart", null)])) builder.add(row);
    builder.closeIdle(Date.parse(at(55 * 60_000)), 30 * 60_000);
    expect(out).toEqual([expect.objectContaining({ sid: "old", next_route: null, dwell_ms: 500, scroll_pct: 40 })]);
    expect(builder.openSessions).toBe(1);
  });
});

describe("assignSplits", () => {
  test("70/15/15 by session start time", () => {
    const pvs = Array.from({ length: 20 }, (_, i) => ({ sid: `s${String(19 - i).padStart(2, "0")}`, session_start: at(i * 1_000) }) as PageView);
    const splits = assignSplits(pvs);
    const ordered = pvs.map((pv) => splits.get(pv.sid));
    expect(ordered).toEqual([...Array(14).fill("train"), ...Array(3).fill("validation"), ...Array(3).fill("test")]);
  });
});
