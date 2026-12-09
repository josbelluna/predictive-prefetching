import type { PageView } from "pp-core";
import { describe, expect, it } from "vitest";
import { actionOrder, benchDwell, chooseAction, isFunnel, landingPath, sampleSessions, splitSessions, type Candidate } from "../src/plan";
import { normalizePathname } from "../src/replay";

const pv = (sid: string, depth: number, route: string, next: string | null): PageView => ({
  sid,
  session_start: `2020-11-${String((sid.charCodeAt(0) % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
  route,
  path: route,
  history: [],
  next_route: next,
  scroll_pct: 0,
  dwell_ms: 4000,
  depth,
  device: "desktop",
  hovers: [],
  areas: [],
  forms: [],
});

describe("splitSessions", () => {
  it("groups test page views by session, in page order", () => {
    const pageviews = Array.from({ length: 40 }, (_, i) => [pv(`s${i}`, 2, "/cart", null), pv(`s${i}`, 1, "/", "/cart")]).flat();
    const { train, test } = splitSessions(pageviews);
    expect(train.length).toBeGreaterThan(0);
    expect(test.length).toBeGreaterThan(0);
    for (const s of test) expect(s.pages.map((p) => p.depth)).toEqual([1, 2]);
  });
});

describe("sampleSessions", () => {
  const sessions = Array.from({ length: 10 }, (_, i) => ({ sid: `s${i}`, pages: [pv(`s${i}`, 1, "/", "/shop"), pv(`s${i}`, 2, "/shop", "/cart"), pv(`s${i}`, 3, "/cart", null)] }));

  it("is seeded and cuts long sessions", () => {
    const a = sampleSessions(sessions, 4, 7, 2);
    expect(a.map((s) => s.sid)).toEqual(sampleSessions(sessions, 4, 7, 2).map((s) => s.sid));
    expect(new Set(a.map((s) => s.sid)).size).toBe(4);
    expect(a.every((s) => s.pages.length === 2)).toBe(true);
  });

  it("draws funnelShare of the sample from sessions that leave a page through a button or form", () => {
    const withForm = (sid: string) => ({ sid, pages: [{ ...pv(sid, 1, "/cart", "/checkout/shipping"), trigger: "form" as const }, pv(sid, 2, "/checkout/shipping", null)] });
    const pool = [...sessions, withForm("f1"), withForm("f2"), withForm("f3")];
    const a = sampleSessions(pool, 4, 7, 3, 0.5);
    expect(a.length).toBe(4);
    expect(a.filter(isFunnel).length).toBe(2);
    expect(sampleSessions(pool, 6, 7, 3, 1).filter(isFunnel).length).toBe(3);
    expect(isFunnel({ sid: "x", pages: [{ ...pv("x", 1, "/cart", null), trigger: "form" }] })).toBe(false);
  });
});

describe("benchDwell", () => {
  it("scales, then clamps", () => {
    expect(benchDwell(8000, { scale: 0.5, minMs: 1000, capMs: 10_000 })).toBe(4000);
    expect(benchDwell(100, { scale: 0.5, minMs: 1000, capMs: 10_000 })).toBe(1000);
    expect(benchDwell(120_000, { scale: 0.5, minMs: 1000, capMs: 10_000 })).toBe(10_000);
  });
});

describe("landingPath", () => {
  it("uses the recorded pathname, else fills the template", () => {
    expect(landingPath({ route: "/products/[id]", path: "/products/google-tee" })).toBe("/products/google-tee");
    expect(landingPath({ route: "/products/[id]" })).toBe("/products/1");
  });
});

describe("chooseAction", () => {
  const candidates: Candidate[] = [
    { kind: "link", index: 0, pathname: "/cart", route: "/cart" },
    { kind: "button", index: 0, pathname: "/cart", route: "/cart" },
    { kind: "link", index: 1, pathname: "/products/1", route: "/products/[id]" },
    { kind: "link", index: 2, pathname: "/products/2", route: "/products/[id]" },
    { kind: "form", index: 0, pathname: "/checkout/shipping", route: "/checkout/shipping" },
  ];
  const first = () => 0;

  it("prefers the element kind of the recorded trigger", () => {
    expect(actionOrder("programmatic")[0]).toBe("button");
    expect(chooseAction(candidates, { route: "/cart" }, "/products/9", "programmatic", first)?.kind).toBe("button");
    expect(chooseAction(candidates, { route: "/cart" }, "/products/9", "click", first)?.kind).toBe("link");
  });

  it("falls back to another kind, and never picks the current page", () => {
    expect(chooseAction(candidates, { route: "/checkout/shipping" }, "/cart", "click", first)?.kind).toBe("form");
    expect(chooseAction(candidates, { route: "/products/[id]" }, "/products/1", "click", first)?.pathname).toBe("/products/2");
    expect(chooseAction(candidates, { route: "/news" }, "/", "click", first)).toBeUndefined();
  });

  it("picks the recorded pathname when the page links to it", () => {
    expect(chooseAction(candidates, { route: "/products/[id]", path: "/products/2" }, "/", "click", first)?.pathname).toBe("/products/2");
    expect(chooseAction(candidates, { route: "/products/[id]", path: "/products/7" }, "/", "click", first)?.pathname).toBe("/products/1");
  });
});

describe("normalizePathname", () => {
  it("maps Next.js prefetch URLs to their page", () => {
    expect(normalizePathname("/products/1")).toBe("/products/1");
    expect(normalizePathname("/products/1.segments/_tree.segment.rsc")).toBe("/products/1");
    expect(normalizePathname("/index.segments/_tree.segment.rsc")).toBe("/");
    expect(normalizePathname("/shop/")).toBe("/shop");
    expect(normalizePathname("/")).toBe("/");
  });
});
