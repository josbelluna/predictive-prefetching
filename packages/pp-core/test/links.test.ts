import { expect, test } from "vitest";
import type { PageView } from "../src/pageviews";
import { LinkCounter } from "../src/links";

const pv = (sid: string, path: string, next_path: string | undefined, next_route: string | null = "/products/[id]"): PageView => ({
  sid,
  session_start: "2026-11-10T00:00:00.000Z",
  route: "/",
  path,
  history: [],
  next_route,
  ...(next_path !== undefined ? { next_path } : {}),
  scroll_pct: 0,
  dwell_ms: 0,
  depth: 1,
  device: "desktop",
  hovers: [],
  areas: [],
  forms: [],
});

test("ranks the pathnames chosen from each page by page views, among those chosen by enough sessions", () => {
  const links = new LinkCounter();
  for (const sid of ["a", "b", "c"]) links.add(pv(sid, "/", "/products/661"));
  for (let i = 0; i < 5; i++) links.add(pv("a", "/", "/products/668"));
  links.add(pv("b", "/", "/products/668"));
  links.add(pv("c", "/", "/products/668"));
  for (let i = 0; i < 9; i++) links.add(pv("a", "/", "/orders/5531", "/orders/[id]"));
  expect(links.dirty).toBe(true);

  expect(links.table()).toEqual({ "/": { "/products/[id]": ["/products/668", "/products/661"] } });
  expect(links.table({ minSessions: 1, maxPaths: 1 })).toEqual({
    "/": { "/orders/[id]": ["/orders/5531"], "/products/[id]": ["/products/668"] },
  });
});

test("ignores exits, page views without paths, and reloads of the same pathname", () => {
  const links = new LinkCounter();
  links.add(pv("a", "/", undefined, null));
  links.add({ ...pv("a", "/", "/products/1"), path: undefined });
  links.add(pv("a", "/", "/"));
  expect(links.dirty).toBe(false);
  expect(links.table({ minSessions: 1 })).toEqual({});
});
