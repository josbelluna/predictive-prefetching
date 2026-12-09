import { expect, test } from "vitest";
import type { NavTrigger } from "pp-sdk";
import { buildCatalog } from "../src/catalog";
import type { PageView } from "../src/pageviews";

const pv = (path: string, next_path?: string, trigger?: NavTrigger): PageView => ({
  sid: "s",
  session_start: "2026-11-10T00:00:00.000Z",
  route: "/",
  path,
  history: [],
  next_route: next_path === undefined ? null : "/x",
  ...(next_path !== undefined ? { next_path } : {}),
  ...(trigger ? { trigger } : {}),
  scroll_pct: 0,
  dwell_ms: 0,
  depth: 1,
  device: "desktop",
  hovers: [],
  areas: [],
  forms: [],
});

test("lists pathnames by page views and each page's exits by use, as links or buttons", () => {
  const catalog = buildCatalog([
    pv("/", "/shop/a", "click"),
    pv("/", "/shop/a", "click"),
    pv("/", "/products/b", "click"),
    pv("/shop/a", "/products/b", "click"),
    pv("/shop/a"),
    pv("/shop/a"),
    pv("/products/b", "/cart", "programmatic"),
    pv("/products/b", "/products/b", "click"),
    pv("/cart", "/checkout/shipping", "form"),
    pv("/cart"),
  ]);
  expect(catalog.paths).toEqual(["/", "/shop/a", "/cart", "/products/b", "/checkout/shipping"]);
  expect(catalog.views).toEqual([3, 3, 2, 2, 0]);
  expect(catalog.exits).toEqual({
    "/": [
      [1, 0],
      [3, 0],
    ],
    "/products/b": [[2, 1]],
    "/shop/a": [[3, 0]],
  });
});

test("keeps the most taken exits of each page", () => {
  const catalog = buildCatalog([pv("/", "/a", "click"), pv("/", "/b", "click"), pv("/", "/b", "click")], { maxExits: 1 });
  expect(catalog.exits["/"]).toEqual([[catalog.paths.indexOf("/b"), 0]]);
});
