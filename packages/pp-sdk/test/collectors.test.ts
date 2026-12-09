import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  addLink,
  pointer,
  resetPage,
  setScroll,
  setVisibility,
  settle,
  startTelemetry,
  type Harness,
} from "./helpers";

let h: Harness | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  resetPage("/");
  setScroll(0, 768);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

afterEach(() => {
  h?.pp.stop();
  h = undefined;
  vi.useRealTimers();
});

describe("pageview", () => {
  test("initial page view, with its pathname but not its query string", () => {
    resetPage("/docs/?tab=1");
    h = startTelemetry();
    const [pv] = h.ofType("pageview");
    expect(pv).toEqual({ route: "/docs", prev_route: null, nav_type: "initial", path: "/docs", seq: 0, t: expect.any(Number), type: "pageview" });
  });

  test("soft navigation emits navigation then pageview, ignoring same-path changes", () => {
    h = startTelemetry();
    h.pp.notifyRouteChange("/products/9");
    h.pp.notifyRouteChange("/products/9?color=red");
    const pvs = h.ofType("pageview");
    expect(pvs).toHaveLength(2);
    expect(pvs[1]).toMatchObject({ route: "/products/[id]", prev_route: "/", nav_type: "push", path: "/products/9" });
    const [nav] = h.ofType("navigation");
    expect(nav).toBeUndefined(); // still waiting for the ready marker
  });

  test("pages outside the manifest emit nothing", () => {
    resetPage("/admin/secret");
    h = startTelemetry();
    expect(h.events).toHaveLength(0);
    h.pp.notifyRouteChange("/cart");
    expect(h.ofType("pageview")[0]).toMatchObject({ route: "/cart", prev_route: null });
  });

  test("a reload in the same tab keeps the session and links prev_route", () => {
    h = startTelemetry();
    h.pp.notifyRouteChange("/cart");
    const sid = h.pp.sid;
    h.pp.stop();
    window.history.replaceState(null, "", "/cart");
    h = startTelemetry();
    expect(h.pp.sid).toBe(sid);
    const [pv] = h.ofType("pageview");
    expect(pv).toMatchObject({ nav_type: "initial", prev_route: "/cart" });
    expect(pv!.seq).toBeGreaterThan(1);
  });
});

describe("scroll", () => {
  test("the baseline waits for the ready marker after a soft navigation", async () => {
    document.body.innerHTML = `<main data-pp-ready="home"></main>`;
    setScroll(0, 4000);
    h = startTelemetry();
    await settle();
    expect(h.ofType("scroll")).toHaveLength(1);
    h.pp.notifyRouteChange("/cart");
    await settle(1_000);
    expect(h.ofType("scroll")).toHaveLength(1);
    document.body.innerHTML = `<main data-pp-ready="cart"></main>`;
    await settle();
    expect(h.ofType("scroll").map((e) => e.route)).toEqual(["/", "/cart"]);
  });

  test("baseline at settle, then every +5 points, throttled", async () => {
    setScroll(0, 4000);
    h = startTelemetry();
    await settle();
    expect(h.ofType("scroll").map((e) => e.depth_pct)).toEqual([19]);

    setScroll(200, 4000);
    for (let i = 0; i < 10; i++) window.dispatchEvent(new Event("scroll"));
    setScroll(220, 4000);
    await settle(300);
    expect(h.ofType("scroll").map((e) => e.depth_pct)).toEqual([19, 24]);

    setScroll(3232, 4000);
    window.dispatchEvent(new Event("scroll"));
    await settle(300);
    expect(h.ofType("scroll").map((e) => e.depth_pct)).toEqual([19, 24, 100]);
  });
});

describe("hover", () => {
  test("dwell is measured from enter to leave, ignoring moves into children", async () => {
    const link = addLink("/products/5");
    const child = document.createElement("span");
    link.appendChild(child);
    h = startTelemetry();
    pointer("pointerover", link);
    await settle(200);
    pointer("pointerout", link, { relatedTarget: child });
    pointer("pointerover", child);
    await settle(220);
    pointer("pointerout", child, { relatedTarget: document.body });
    expect(h.ofType("hover")).toEqual([expect.objectContaining({ target_route: "/products/[id]", dwell_ms: 420, route: "/" })]);
  });

  test("clicking the hovered link ends the hover, so render time is not dwell", async () => {
    const link = addLink("/cart");
    h = startTelemetry();
    pointer("pointerover", link);
    await settle(150);
    link.click();
    await settle(300);
    h.pp.notifyRouteChange("/cart");
    expect(h.ofType("hover")).toEqual([expect.objectContaining({ target_route: "/cart", dwell_ms: 150, route: "/" })]);
  });

  test("touchstart on a link is a hover with zero dwell", () => {
    const link = addLink("/cart");
    h = startTelemetry();
    link.dispatchEvent(new Event("touchstart", { bubbles: true }));
    expect(h.ofType("hover")).toEqual([expect.objectContaining({ target_route: "/cart", dwell_ms: 0 })]);
  });
});

describe("navigation", () => {
  test("click, then marker, then notify: latency is click to marker", async () => {
    document.body.innerHTML = `<main data-pp-ready="home"></main>`;
    const link = addLink("/products/7");
    h = startTelemetry();
    await settle(1_000);
    link.click();
    await settle(30);
    document.body.innerHTML = `<main data-pp-ready="p7"></main>`;
    await settle(20);
    h.pp.notifyRouteChange("/products/7");
    const [nav] = h.ofType("navigation");
    expect(nav).toMatchObject({ route: "/", to_route: "/products/[id]", trigger: "click", was_prefetched: false, latency_ms: 30 });
    const pv = h.ofType("pageview")[1]!;
    expect(nav!.seq).toBeLessThan(pv.seq);
  });

  test("click, notify, then marker: waits for the marker", async () => {
    document.body.innerHTML = `<main data-pp-ready="home"></main>`;
    const link = addLink("/products/7");
    h = startTelemetry();
    h.pp.reportPrefetch({ href: "/products/7?utm=x", source: "counter", rule: "land", p: 0.4, bytes: 900 });
    await settle(1_000);
    link.click();
    await settle(10);
    h.pp.notifyRouteChange("/products/7");
    await settle(110);
    expect(h.ofType("navigation")).toHaveLength(0);
    document.body.innerHTML = `<main data-pp-ready="p7"></main>`;
    await settle(1);
    expect(h.ofType("navigation")[0]).toMatchObject({ trigger: "click", was_prefetched: true, latency_ms: 120 });
  });

  test("Enter on a focused link is a key trigger", async () => {
    const link = addLink("/cart");
    h = startTelemetry();
    link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    link.click();
    h.pp.notifyRouteChange("/cart");
    h.pp.markReady();
    expect(h.ofType("navigation")[0]).toMatchObject({ trigger: "key", latency_ms: 0 });
  });

  test("popstate and navType pop is a back trigger; programmatic otherwise", async () => {
    h = startTelemetry();
    h.pp.notifyRouteChange("/cart");
    h.pp.markReady();
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle(40);
    h.pp.notifyRouteChange("/", { navType: "pop" });
    await settle(10);
    h.pp.markReady();
    expect(h.ofType("navigation").map((n) => [n.trigger, n.latency_ms])).toEqual([
      ["programmatic", 0],
      ["back", 50],
    ]);
  });

  test("latency is null when the marker never appears", async () => {
    document.body.innerHTML = `<main data-pp-ready="home"></main>`;
    h = startTelemetry();
    await settle(1_000);
    h.pp.notifyRouteChange("/cart");
    await settle(10_100);
    expect(h.ofType("navigation")[0]).toMatchObject({ latency_ms: null, trigger: "programmatic" });
  });

  test("a click followed by pagehide is a full-page navigation", () => {
    const link = addLink("/docs/a/b");
    h = startTelemetry();
    link.click();
    window.dispatchEvent(new Event("pagehide"));
    expect(h.ofType("navigation")[0]).toMatchObject({ to_route: "/docs/[section]/[page]", trigger: "click", hard: true, latency_ms: null });
  });

  test("modified clicks and new-tab links are not navigations", () => {
    const link = addLink("/cart");
    const blank = addLink("/cart");
    blank.setAttribute("target", "_blank");
    h = startTelemetry();
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    blank.click();
    window.dispatchEvent(new Event("pagehide"));
    expect(h.ofType("navigation")).toHaveLength(0);
  });

  test("a click that lands on another route soon after is a redirect; much later it is a separate navigation", async () => {
    const link = addLink("/docs");
    h = startTelemetry();
    link.click();
    await settle(400);
    h.pp.notifyRouteChange("/cart");
    h.pp.markReady();
    expect(h.ofType("navigation")[0]).toMatchObject({ to_route: "/cart", requested_route: "/docs", trigger: "click", hard: false, latency_ms: 400 });

    const product = addLink("/products/1");
    product.click();
    h.pp.notifyRouteChange("/products/2");
    h.pp.markReady();
    expect(h.ofType("navigation")[1]).not.toHaveProperty("requested_route");

    addLink("/docs").click();
    await settle(6_000);
    h.pp.notifyRouteChange("/");
    h.pp.markReady();
    expect(h.ofType("navigation")[2]).toMatchObject({ to_route: "/", trigger: "programmatic" });
  });

  describe("with the Navigation API", () => {
    function stubNavigation(): (init: { type?: string; url: string; sameDocument: boolean; formData?: boolean }) => void {
      const navigation = new EventTarget();
      Object.defineProperty(window, "navigation", { value: navigation, configurable: true });
      return ({ type = "push", url, sameDocument, formData = false }) => {
        const e = Object.assign(new Event("navigate"), {
          navigationType: type,
          destination: { url: new URL(url, location.href).href, sameDocument },
          hashChange: false,
          formData: formData ? new FormData() : null,
          downloadRequest: null,
        });
        navigation.dispatchEvent(e);
      };
    }
    afterEach(() => Reflect.deleteProperty(window, "navigation"));

    test("code that sets location is a hard programmatic navigation; so is a back to another document", () => {
      const navigate = stubNavigation();
      h = startTelemetry();
      navigate({ url: "/cart", sameDocument: false });
      window.dispatchEvent(new Event("pagehide"));
      expect(h.ofType("navigation")[0]).toMatchObject({ to_route: "/cart", trigger: "programmatic", hard: true, latency_ms: null });

      window.dispatchEvent(new Event("pageshow"));
      navigate({ type: "traverse", url: "/docs", sameDocument: false });
      window.dispatchEvent(new Event("pagehide"));
      expect(h.ofType("navigation")[1]).toMatchObject({ to_route: "/docs", trigger: "back", hard: true });
    });

    test("a click the app routes itself is not reported as a full-page navigation when the tab then closes", () => {
      const navigate = stubNavigation();
      const link = addLink("/cart");
      h = startTelemetry();
      link.click();
      navigate({ url: "/cart", sameDocument: true });
      window.dispatchEvent(new Event("pagehide"));
      expect(h.ofType("navigation")).toHaveLength(0);
    });

    test("soft navigations without an intent are left to the route change", () => {
      const navigate = stubNavigation();
      h = startTelemetry();
      navigate({ url: "/cart", sameDocument: true });
      h.pp.notifyRouteChange("/cart");
      h.pp.markReady();
      expect(h.ofType("navigation")[0]).toMatchObject({ to_route: "/cart", trigger: "programmatic", hard: false });
    });
  });

  test("a submitted form is a form trigger, whether the app routes or the browser loads the page", () => {
    document.body.innerHTML = `<form data-pp-form="search" action="/products/3"><button>Go</button></form>`;
    const form = document.querySelector("form")!;
    form.addEventListener("submit", (e) => e.preventDefault());
    h = startTelemetry();
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    h.pp.notifyRouteChange("/cart");
    h.pp.markReady();
    expect(h.ofType("navigation")[0]).toMatchObject({ to_route: "/cart", requested_route: "/products/[id]", trigger: "form", hard: false });

    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    window.dispatchEvent(new Event("pagehide"));
    expect(h.ofType("navigation")[1]).toMatchObject({ route: "/cart", to_route: "/products/[id]", trigger: "form", hard: true, latency_ms: null });
  });
});

describe("form", () => {
  test("the first focus or input in a form names it once per page view, by slug or by action template", () => {
    document.body.innerHTML = `
      <form data-pp-form="Quote"><input id="a"><input id="b"></form>
      <form action="/products/12?ref=x"><input id="c"></form>
      <form data-pp-form="not a slug!"><input id="d"></form>
      <form><input id="e"></form>`;
    h = startTelemetry();
    const focus = (id: string) => document.getElementById(id)!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    for (const id of ["a", "b", "c", "d", "e"]) focus(id);
    document.getElementById("a")!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(h.ofType("form").map((e) => [e.route, e.form])).toEqual([
      ["/", "quote"],
      ["/", "/products/[id]"],
    ]);
    h.pp.notifyRouteChange("/cart");
    focus("a");
    expect(h.ofType("form").map((e) => [e.route, e.form])).toEqual([
      ["/", "quote"],
      ["/", "/products/[id]"],
      ["/cart", "quote"],
    ]);
  });
});

describe("prefetch", () => {
  class FakeObserver {
    static last: FakeObserver | undefined;
    constructor(readonly cb: (list: { getEntries(): unknown[] }) => void) {
      FakeObserver.last = this;
    }
    observe() {}
    disconnect() {}
    push(entries: unknown[]) {
      this.cb({ getEntries: () => entries });
    }
  }

  test("sums Resource Timing bytes for the prefetched path over the window", async () => {
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    h = startTelemetry();
    const at = performance.now();
    h.pp.reportPrefetch({ href: "/products/7", source: "ml", rule: "scroll", p: 0.25 });
    FakeObserver.last!.push([
      { name: "http://localhost:3000/products/7?_rsc=abc", startTime: at + 5, transferSize: 1200 },
      { name: "http://localhost:3000/products/7?_rsc=def", startTime: at + 9, transferSize: 300 },
      { name: "http://localhost:3000/products/8", startTime: at + 9, transferSize: 999 },
      { name: "http://localhost:3000/products/7", startTime: at - 1_000, transferSize: 999 },
    ]);
    expect(h.ofType("prefetch")).toHaveLength(0);
    await settle(3_100);
    expect(h.ofType("prefetch")[0]).toMatchObject({ target_route: "/products/[id]", source: "ml", rule: "scroll", p: 0.25, bytes: 1500 });
    vi.unstubAllGlobals();
  });

  test("omits bytes when no entry matched", async () => {
    vi.stubGlobal("PerformanceObserver", FakeObserver);
    h = startTelemetry();
    h.pp.reportPrefetch({ href: "/cart", source: "counter", rule: "dwell", p: 0.3 });
    await settle(3_100);
    expect(h.ofType("prefetch")[0]).not.toHaveProperty("bytes");
    vi.unstubAllGlobals();
  });
});

describe("lifecycle", () => {
  test("hiding the tab flushes buffered events by beacon", async () => {
    h = startTelemetry();
    await settle();
    setVisibility("hidden");
    await settle(1);
    expect(h.sent.at(-1)!.mode).toBe("beacon");
    expect(h.sent.at(-1)!.batch.events.map((e) => e.type)).toEqual(["pageview", "scroll"]);

    setVisibility("visible");
    h.pp.notifyRouteChange("/cart");
    h.pp.markReady();
    window.dispatchEvent(new Event("pagehide"));
    await settle(1);
    expect(h.sent.at(-1)!.mode).toBe("beacon");
    expect(h.sent.at(-1)!.batch.events.map((e) => e.type)).toEqual(["navigation", "pageview"]);
  });

  test("pending events are settled before the beacon", async () => {
    document.body.innerHTML = `<main data-pp-ready="home"></main>`;
    h = startTelemetry();
    h.pp.notifyRouteChange("/cart");
    setVisibility("hidden");
    await settle(1);
    const types = h.sent.at(-1)!.batch.events.map((e) => e.type);
    expect(types.slice(-2)).toEqual(["navigation", "pageview"]);
  });
});
