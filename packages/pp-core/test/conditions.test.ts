import { describe, expect, test } from "vitest";
import { conditionFromKey, conditionKey, conditionsMet, orderConditionKeys } from "../src/conditions";

describe("conditionsMet", () => {
  test("land always holds; scroll and dwell hold at or above their thresholds; areas, hovers, then forms follow", () => {
    expect(conditionsMet({ scroll_pct: 0, dwell_ms: 0, hovers: [], areas: [], forms: [] })).toEqual(["land"]);
    expect(conditionsMet({ scroll_pct: 50, dwell_ms: 10_000, hovers: ["/cart"], areas: ["nav:00ff"], forms: ["quote"] })).toEqual([
      "land",
      { scroll: 25 },
      { scroll: 50 },
      { dwell_ms: 2_000 },
      { dwell_ms: 10_000 },
      { area: "nav:00ff" },
      { hover: "/cart" },
      { form: "quote" },
    ]);
  });
});

describe("condition keys", () => {
  test("round-trip, and order as land, scroll, dwell, sorted areas, sorted hovers, sorted forms", () => {
    for (const c of ["land", { scroll: 50 }, { dwell_ms: 2000 }, { area: "nav:00ff" }, { hover: "/a:b" }, { form: "/checkout/[step]" }] as const) {
      expect(conditionFromKey(conditionKey(c))).toEqual(c);
    }
    expect(
      orderConditionKeys(["form:quote", "hover:/b", "area:z", "form:/cart", "hover:/a", "dwell:2000", "area:a", "scroll:50", "land", "scroll:25"]),
    ).toEqual(["land", "scroll:25", "scroll:50", "dwell:2000", "area:a", "area:z", "hover:/a", "hover:/b", "form:/cart", "form:quote"]);
  });
});
