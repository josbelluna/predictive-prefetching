import { describe, expect, test } from "vitest";
import { isMapper } from "../src/mapper";

const mapper = (method: string) => ({
  version: 1,
  method,
  threshold: 0.2,
  min_support: 20,
  pageviews: 30,
  routes: { "/": [{ when: "land", prefetch: [{ route: "/shop", p: 0.4 }] }] },
});

describe("isMapper", () => {
  test("accepts counter, graph, and ml mappers, and rejects unknown methods", () => {
    expect(isMapper(mapper("counter"))).toBe(true);
    expect(isMapper(mapper("graph"))).toBe(true);
    expect(isMapper(mapper("ml"))).toBe(true);
    expect(isMapper(mapper("graph-v9"))).toBe(false);
  });

  test("accepts rules with a route history, including ones with no targets, and rejects a malformed history", () => {
    const withAfter = (after: unknown) => ({
      ...mapper("graph"),
      routes: {
        "/": [
          { when: "land", prefetch: [{ route: "/shop", p: 0.4 }] },
          { when: "land", after, prefetch: [] },
        ],
      },
    });
    expect(isMapper(withAfter(["/search"]))).toBe(true);
    expect(isMapper(withAfter("/search"))).toBe(false);
    expect(isMapper(withAfter([1]))).toBe(false);
  });

  test("accepts form conditions", () => {
    const withWhen = (when: unknown) => ({ ...mapper("counter"), routes: { "/": [{ when, prefetch: [{ route: "/shop", p: 0.4 }] }] } });
    expect(isMapper(withWhen({ form: "quote" }))).toBe(true);
    expect(isMapper(withWhen({ form: "/checkout/[step]" }))).toBe(true);
    expect(isMapper(withWhen({ form: 3 }))).toBe(false);
  });

  test("accepts learned links by page and template, and rejects malformed ones", () => {
    const withLinks = (links: unknown) => ({ ...mapper("counter"), links });
    expect(isMapper(withLinks({ "/": { "/products/[id]": ["/products/668", "/products/661"] } }))).toBe(true);
    expect(isMapper(withLinks({ "/": { "/products/[id]": "/products/668" } }))).toBe(false);
    expect(isMapper(withLinks({ "/": ["/products/668"] }))).toBe(false);
    expect(isMapper(withLinks([]))).toBe(false);
  });

  test("loads a v0.3 counting mapper as a counter mapper", () => {
    const legacy = mapper("counting");
    expect(isMapper(legacy)).toBe(true);
    expect(legacy.method).toBe("counter");
  });
});
