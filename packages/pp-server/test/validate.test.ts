import { compileManifest } from "pp-sdk";
import { describe, expect, test } from "vitest";
import { deviceClass, hostAllowed, validateBatch } from "../src/validate";

const known = new Set(["/", "/docs", "/products/[id]", "/cart"]);
const matcher = compileManifest({ routes: [...known] });
const sid = "4f0e8a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
const batch = (events: unknown[], extra: Record<string, unknown> = {}) => ({ v: 2, site: "demo", sid, events, ...extra });
const base = { seq: 0, t: 0, route: "/" };
const scroll = { ...base, type: "scroll", depth_pct: 10 };

describe("validateBatch", () => {
  test("accepts every event type", () => {
    const result = validateBatch(
      batch([
        { ...base, type: "pageview", prev_route: null, nav_type: "initial" },
        { ...base, type: "pageview", prev_route: "/", nav_type: "push", path: "/" },
        { ...base, type: "scroll", depth_pct: 40 },
        { ...base, type: "hover", target_route: "/products/[id]", dwell_ms: 320 },
        { ...base, type: "area", group: "nav:3f2a", dwell_ms: 450 },
        { ...base, type: "form", form: "quote" },
        { ...base, type: "form", form: "/cart" },
        { ...base, type: "prefetch", target_route: "/cart", source: "counter", rule: "scroll", p: 0.31, bytes: 1200 },
        { ...base, type: "prefetch", target_route: "/cart", source: "ml", rule: "hover", p: 0.6 },
        { ...base, type: "prefetch", target_route: "/products/[id]", source: "graph", rule: "form", via: "recent", p: 0.5 },
        { ...base, type: "navigation", to_route: "/cart", trigger: "form", was_prefetched: false, latency_ms: 80 },
        { ...base, type: "navigation", to_route: "/cart", requested_route: "/docs", trigger: "click", hard: false, was_prefetched: false, latency_ms: 80 },
        { ...base, type: "navigation", to_route: "/cart", trigger: "programmatic", hard: true, was_prefetched: false, latency_ms: null },
        // From clients still running the v0.3 SDK.
        { ...base, type: "prefetch", target_route: "/cart", source: "counting", rule: "land", p: 0.4 },
        { ...base, type: "navigation", to_route: "/cart", trigger: "click", was_prefetched: true, latency_ms: null },
      ]),
      known,
    );
    expect(result).toMatchObject({ ok: true, droppedUnknownRoute: 0 });
  });

  test("rejects unknown fields, so raw URLs cannot slip through", () => {
    const result = validateBatch(batch([{ ...base, type: "hover", target_route: "/docs", dwell_ms: 10, href: "/products/1?x" }]), known);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain("unknown fields for hover: href");
    expect(validateBatch(batch([scroll], { url: "x" }), known).ok).toBe(false);
  });

  test.each([
    ["the v1 format", { v: 1, site: "demo", sid, events: [scroll] }],
    ["bad sid", { v: 2, site: "demo", sid: "abc", events: [scroll] }],
    ["empty events", batch([])],
    ["unknown type", batch([{ ...base, type: "click" }])],
    ["a removed event type", batch([{ ...base, type: "cursor", samples: [{ dt: 0, x: 500, y: 500 }] }])],
    ["a pageview with a viewport", batch([{ ...base, type: "pageview", prev_route: null, nav_type: "initial", viewport: [3, 1] }])],
    ["a path with a query string", batch([{ ...base, type: "pageview", prev_route: null, nav_type: "initial", path: "/?email=x" }])],
    ["a path with a fragment", batch([{ ...base, type: "pageview", prev_route: null, nav_type: "initial", path: "/#top" }])],
    ["an absolute URL as path", batch([{ ...base, type: "pageview", prev_route: null, nav_type: "initial", path: "https://shop.test/" }])],
    ["a path on another event", batch([{ ...scroll, path: "/" }])],
    ["a malformed area group", batch([{ ...base, type: "area", group: "nav", dwell_ms: 400 }])],
    ["free text in an area group", batch([{ ...base, type: "area", group: "jane.doe@example.com:00ff", dwell_ms: 400 }])],
    ["negative seq", batch([{ ...scroll, seq: -1 }])],
    ["numeric route", batch([{ ...scroll, route: 3 }])],
    ["absolute URL as route", batch([{ ...scroll, route: "https://shop.test/cart" }])],
    ["p above 1", batch([{ ...base, type: "prefetch", target_route: "/cart", source: "counter", rule: "land", p: 1.5 }])],
    ["a hover prefetch", batch([{ ...base, type: "prefetch", target_route: "/cart", source: "hover", rule: "land", p: 1 }])],
    ["free text as a form ID", batch([{ ...base, type: "form", form: "jane.doe@example.com" }])],
    ["a form event with field values", batch([{ ...base, type: "form", form: "quote", fields: { email: "x" } }])],
    ["an unknown URL source", batch([{ ...base, type: "prefetch", target_route: "/cart", source: "counter", rule: "land", via: "/cart?x", p: 0.5 }])],
    ["a requested URL", batch([{ ...base, type: "navigation", to_route: "/cart", requested_route: "https://x.test/a", trigger: "click", was_prefetched: false, latency_ms: 1 }])],
    ["a non-boolean hard", batch([{ ...base, type: "navigation", to_route: "/cart", trigger: "click", hard: 1, was_prefetched: false, latency_ms: 1 }])],
    ["a prefetch without a rule", batch([{ ...base, type: "prefetch", target_route: "/cart", source: "counter", p: 0.5 }])],
  ])("rejects %s", (_, body) => {
    expect(validateBatch(body, known).ok).toBe(false);
  });

  test("drops events that reference unknown routes", () => {
    const result = validateBatch(
      batch([
        { ...base, type: "hover", target_route: "/admin", dwell_ms: 10 },
        { ...base, type: "form", form: "/admin" },
        { ...base, type: "navigation", to_route: "/cart", requested_route: "/admin", trigger: "click", was_prefetched: false, latency_ms: 1 },
        { ...base, type: "scroll", depth_pct: 10 },
      ]),
      known,
    );
    expect(result).toMatchObject({ ok: true, droppedUnknownRoute: 3 });
    if (result.ok) expect(result.batch.events.map((e) => e.type)).toEqual(["scroll"]);
  });

  test("keeps a page view without its path when the path does not match its route", () => {
    const pageview = { ...base, type: "pageview", route: "/products/[id]", prev_route: null, nav_type: "initial" };
    const result = validateBatch(batch([{ ...pageview, path: "/products/42" }, { ...pageview, seq: 1, path: "/cart" }]), known, matcher);
    expect(result).toMatchObject({ ok: true, droppedUnknownRoute: 0, droppedPath: 1 });
    if (result.ok) expect(result.batch.events.map((e) => (e.type === "pageview" ? e.path : e.type))).toEqual(["/products/42", undefined]);
  });
});

test("hostAllowed: the Origin's host, else the forwarded or direct Host, must be listed; no list allows all", () => {
  const allowed = new Set(["shop.example", "localhost:4321"]);
  expect(hostAllowed({ origin: "https://shop.example", host: "pp-server:4321" }, allowed)).toBe(true);
  expect(hostAllowed({ origin: "https://preview-123.vercel.app", host: "shop.example" }, allowed)).toBe(false);
  expect(hostAllowed({ "x-forwarded-host": "shop.example", host: "pp-server:4321" }, allowed)).toBe(true);
  expect(hostAllowed({ host: "LOCALHOST:4321" }, allowed)).toBe(true);
  expect(hostAllowed({ host: "staging.example" }, allowed)).toBe(false);
  expect(hostAllowed({}, allowed)).toBe(false);
  expect(hostAllowed({ origin: "null" }, allowed)).toBe(false);
  expect(hostAllowed({ host: "anything" }, undefined)).toBe(true);
});

test("deviceClass", () => {
  expect(deviceClass("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("desktop");
  expect(deviceClass("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148")).toBe("mobile");
  expect(deviceClass("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)")).toBe("tablet");
  expect(deviceClass("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36")).toBe("tablet");
  expect(deviceClass("Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36")).toBe("mobile");
  expect(deviceClass(undefined)).toBe("desktop");
});
