import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EVENT_TYPES } from "../src/telemetry/schema";
import { addLink, pointer, resetPage, setScroll, settle, startTelemetry } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers();
  setScroll(0, 2000);
});

afterEach(() => {
  vi.useRealTimers();
});

// Templates and the pathnames of visited pages are sent; link targets such as "getting-started" or "install" are not.
const SECRETS = ["jane.doe", "example.com", "secret-token", "frag-anchor", "localhost", "getting-started", "install", "?", "#"];

const ALLOWED_KEYS = new Set([
  "v", "site", "sid", "events",
  "seq", "t", "type", "route",
  "prev_route", "nav_type", "path",
  "group",
  "depth_pct",
  "target_route", "dwell_ms",
  "form",
  "rule", "p", "source", "via", "bytes",
  "to_route", "requested_route", "trigger", "hard", "was_prefetched", "latency_ms",
]);

function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}

test("no query string, fragment, link target, or page text leaves the client", async () => {
  resetPage("/docs?email=jane.doe%40example.com#frag-anchor");
  document.body.innerHTML = `<main data-pp-ready><h1>Account of jane.doe@example.com</h1><form action="/cart?token=secret-token"><input value="secret-token"></form></main>`;
  const a = addLink("/products/42?email=jane.doe%40example.com&token=secret-token#frag-anchor", {
    left: 10,
    top: 10,
    width: 200,
    height: 30,
  });
  const b = addLink("/docs/getting-started/install?q=secret-token", { left: 10, top: 60, width: 200, height: 30 });
  // A zone name that is not a plain slug must not be sent.
  const nav = document.createElement("nav");
  nav.setAttribute("data-pp-zone", "jane.doe@example.com");
  nav.append(a, b);
  document.body.append(nav);

  const h = startTelemetry({ site: "shop" });
  await settle();
  window.dispatchEvent(new Event("scroll"));
  pointer("pointerover", a);
  await settle(300);
  const input = document.querySelector("input")!;
  input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  h.pp.reportPrefetch({
    href: "http://localhost:3000/products/42?email=jane.doe%40example.com",
    source: "counter",
    rule: "land",
    via: "link",
    p: 0.3,
    bytes: 512,
  });
  a.click();
  h.pp.notifyRouteChange("/products/42?email=jane.doe%40example.com#frag-anchor");
  h.pp.markReady();
  await settle(6_000);
  window.dispatchEvent(new Event("pagehide"));
  await settle(1);
  h.pp.stop();

  expect(h.sent.length).toBeGreaterThan(0);
  const types = new Set(h.sent.flatMap((s) => s.batch.events.map((e) => e.type)));
  expect([...types].sort()).toEqual([...EVENT_TYPES].sort());
  const paths = h.sent.flatMap((s) => s.batch.events.flatMap((e) => (e.type === "pageview" ? [e.path] : [])));
  expect(paths).toEqual(["/docs", "/products/42"]);
  for (const { body } of h.sent) {
    const withoutSid = body.replace(/"sid":"[0-9a-f-]{36}"/, "");
    for (const secret of SECRETS) expect(withoutSid).not.toContain(secret);
    for (const key of keysOf(JSON.parse(body))) expect(ALLOWED_KEYS).toContain(key);
  }
});
