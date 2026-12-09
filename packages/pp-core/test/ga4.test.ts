import { describe, expect, test } from "vitest";
import { convertGa4, routeOfGa4, uuidOf, type Ga4Row } from "../src/ga4";
import { pageViewsFromRows } from "../src/pageviews";

const STORE = "https://shop.googlemerchandisestore.com";
const T0 = Date.UTC(2021, 0, 5) * 1000;

function event(user: string, session: number, ms: number, name: string, path?: string, title?: string): Ga4Row {
  return {
    user_pseudo_id: user,
    ga_session_id: String(session),
    event_timestamp: String(T0 + ms * 1000),
    event_name: name,
    page_location: path === undefined ? null : `${STORE}${path}`,
    page_title: title ?? null,
    device_category: "mobile",
  };
}

describe("routeOfGa4", () => {
  test("maps store pages onto demo routes", () => {
    expect(routeOfGa4(`${STORE}/`)).toEqual({ route: "/", path: "/" });
    expect(routeOfGa4(`${STORE}/basket.html`)).toEqual({ route: "/cart", path: "/cart" });
    expect(routeOfGa4(`${STORE}/Google+Redesign`)).toEqual({ route: "/shop", path: "/shop" });
    expect(routeOfGa4(`${STORE}/Google+Redesign/Apparel`, "Apparel | Google Merchandise Store")).toEqual({
      route: "/shop/[category]",
      path: "/shop/apparel",
    });
    expect(routeOfGa4(`${STORE}/Google+Redesign/Apparel/Mens?q=1`, "Mens | Apparel | Google Merchandise Store")).toEqual({
      route: "/shop/[category]",
      path: "/shop/apparel-mens",
    });
    expect(routeOfGa4(`${STORE}/Google+Redesign/Apparel/Google+Dino+Game+Tee`, "Google Dino Game Tee")).toEqual({
      route: "/products/[id]",
      path: "/products/google-dino-game-tee",
    });
  });

  test("without a usable title, products are recognised by their brand", () => {
    expect(routeOfGa4(`${STORE}/Google+Redesign/Lifestyle/YouTube+Leather+Strap+Hat`, "(data deleted)")?.route).toBe("/products/[id]");
    expect(routeOfGa4(`${STORE}/Google+Redesign/Lifestyle/Drinkware`)?.route).toBe("/shop/[category]");
    // Obfuscated variants of the shop's first segment.
    expect(routeOfGa4(`${STORE}/Google Redesign/Lifestyle/Drinkware`)?.path).toBe("/shop/lifestyle-drinkware");
    expect(routeOfGa4(`${STORE}/Google+Greenesign/Apparel/Google+Tee+Green`, "Google Tee Green")?.route).toBe("/products/[id]");
    expect(routeOfGa4(`${STORE}/Google+RMG+Redesign/Lifestyle/Mural+Food+Container`, "Mural Food Container")?.route).toBe("/products/[id]");
    expect(routeOfGa4(`${STORE}/shop.axd/Cart`)?.route).toBe("/cart");
    expect(routeOfGa4(`${STORE}/Google+Analytics/Apparel`)).toBeUndefined();
  });

  test("checkout steps by keyword; other hosts, sign-in, and order confirmation have no route", () => {
    expect(routeOfGa4(`${STORE}/checkout/shipping`)?.route).toBe("/checkout/shipping");
    expect(routeOfGa4(`${STORE}/payment.html`)?.route).toBe("/checkout/payment");
    expect(routeOfGa4(`${STORE}/revieworder.html`)?.route).toBe("/checkout/review");
    expect(routeOfGa4(`${STORE}/ordercompleted.html`)).toBeUndefined();
    expect(routeOfGa4(`${STORE}/signin.html`)).toBeUndefined();
    expect(routeOfGa4("https://example.com/")).toBeUndefined();
    expect(routeOfGa4("(data deleted)")).toBeUndefined();
    expect(routeOfGa4(null)).toBeUndefined();
  });
});

describe("convertGa4", () => {
  test("a session becomes page views with real dwell, scroll, a checkout form, and inferred triggers", () => {
    const rows: Ga4Row[] = [
      event("u1", 1, 0, "page_view", "/"),
      event("u1", 1, 3_000, "scroll", "/"),
      event("u1", 1, 5_000, "page_view", "/Google+Redesign/Apparel/Google+Dino+Game+Tee", "Google Dino Game Tee"),
      event("u1", 1, 9_000, "add_to_cart", "/Google+Redesign/Apparel/Google+Dino+Game+Tee"),
      event("u1", 1, 10_000, "page_view", "/basket.html"),
      // The checkout page itself is not in the export.
      event("u1", 1, 14_000, "begin_checkout", "/basket.html"),
      event("u1", 1, 40_000, "user_engagement", "/basket.html"),
    ];
    const { rows: out, stats } = convertGa4(rows);
    const pvs = pageViewsFromRows(out);
    expect(pvs.map((pv) => [pv.route, pv.next_route, pv.dwell_ms, pv.scroll_pct, pv.forms, pv.device])).toEqual([
      ["/", "/products/[id]", 5_000, 90, [], "mobile"],
      ["/products/[id]", "/cart", 5_000, 0, [], "mobile"],
      ["/cart", "/checkout/shipping", 4_001, 0, ["checkout"], "mobile"],
      ["/checkout/shipping", null, 25_999, 0, [], "mobile"],
    ]);
    expect(out.filter((r) => r.type === "navigation").map((r) => (r as { trigger: string }).trigger)).toEqual(["click", "programmatic", "form"]);
    expect(stats).toMatchObject({ sessions_in: 1, sessions_out: 1, pageviews: 4, inferred_pageviews: 1, forms: { checkout: 1 } });
    expect(new Set(out.map((r) => r.site))).toEqual(new Set(["ga4"]));
  });

  test("a recorded checkout page replaces the inferred one, and reloads are merged", () => {
    const rows: Ga4Row[] = [
      event("u2", 7, 0, "page_view", "/basket.html"),
      event("u2", 7, 1_000, "page_view", "/basket.html"),
      event("u2", 7, 2_000, "begin_checkout", "/basket.html"),
      event("u2", 7, 2_500, "page_view", "/checkout/shipping"),
      event("u2", 7, 8_000, "add_shipping_info", "/checkout/shipping"),
      event("u2", 7, 8_200, "page_view", "/payment.html"),
    ];
    const { rows: out, stats } = convertGa4(rows);
    const pvs = pageViewsFromRows(out);
    expect(pvs.map((pv) => [pv.route, pv.forms])).toEqual([
      ["/cart", ["checkout"]],
      ["/checkout/shipping", ["/checkout/payment"]],
      ["/checkout/payment", []],
    ]);
    expect(stats).toMatchObject({ repeated_pageviews: 1, inferred_pageviews: 0 });
  });

  test("an unmapped page splits the session; sessions without an ID are dropped", () => {
    const rows: Ga4Row[] = [
      event("u3", 1, 0, "page_view", "/"),
      event("u3", 1, 1_000, "page_view", "/signin.html"),
      event("u3", 1, 2_000, "page_view", "/basket.html"),
      { ...event("u4", 1, 0, "page_view", "/"), ga_session_id: null },
    ];
    const { rows: out, stats } = convertGa4(rows);
    const pvs = pageViewsFromRows(out);
    expect(pvs.map((pv) => [pv.route, pv.next_route])).toEqual([
      ["/", null],
      ["/cart", null],
    ]);
    expect(new Set(pvs.map((pv) => pv.sid)).size).toBe(2);
    expect(stats).toMatchObject({ sessions_in: 1, sessions_out: 2, unmapped_pageviews: 1, rows_without_session: 1, top_unmapped: [["/signin.html", 1]] });
  });

  test("session IDs are deterministic UUIDs", () => {
    expect(uuidOf("a:1#0")).toBe(uuidOf("a:1#0"));
    expect(uuidOf("a:1#0")).not.toBe(uuidOf("a:1#1"));
    expect(uuidOf("a:1#0")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
