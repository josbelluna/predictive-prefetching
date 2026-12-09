import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createExecutor, type Executor, type ExecutorOptions } from "../src/executor/executor";
import type { Mapper } from "../src/mapper";
import { LinkGroups } from "../src/telemetry/groups";
import { compileManifest } from "../src/telemetry/manifest";
import type { SiteConfig } from "../src/telemetry/schema";
import { addLink, learningConfig, manifest, pointer, resetPage, setRect, setScroll, settle } from "./helpers";

const mapper: Mapper = {
  version: 4,
  method: "counter",
  threshold: 0.2,
  min_support: 20,
  pageviews: 1000,
  routes: {
    "/": [
      { when: "land", prefetch: [{ route: "/docs", p: 0.5 }] },
      { when: { scroll: 50 }, prefetch: [{ route: "/products/[id]", p: 0.3 }] },
      { when: { dwell_ms: 10_000 }, prefetch: [{ route: "/cart", p: 0.25 }] },
    ],
    "/docs": [{ when: "land", prefetch: [{ route: "/cart", p: 0.4 }, { route: "/products/[id]", p: 0.2 }] }],
    "/products/[id]": [{ when: "land", prefetch: [{ route: "/products/[id]", p: 0.6 }] }],
  },
};

const VISIBLE = { left: 10, top: 10, width: 100, height: 20 };
const OFFSCREEN = { left: 10, top: 5_000, width: 100, height: 20 };

let executor: Executor | undefined;
/** What the fake mapper endpoint serves. */
let served: Mapper = mapper;

beforeEach(() => {
  vi.useFakeTimers();
  resetPage("/");
  setScroll(0, 4_000);
  served = mapper;
});

afterEach(() => {
  executor?.stop();
  executor = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** `null` stands for a config that could not be loaded. */
function start(config: SiteConfig | null = { ...learningConfig, mapper_url: "/pp/v1/mapper?site=t&v=4" }, options: Partial<ExecutorOptions> = {}) {
  const prefetch = vi.fn<(href: string) => void>();
  const reportPrefetch = vi.fn();
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify(served), { status: 200 }));
  executor = createExecutor({
    manifest,
    prefetch,
    telemetry: { config: Promise.resolve(config ?? undefined), reportPrefetch },
    fetch: fetchImpl as unknown as typeof fetch,
    ...options,
  });
  executor.start();
  return { prefetch, reportPrefetch, fetchImpl, hrefs: () => prefetch.mock.calls.map(([href]) => href) };
}

function scrollTo(scrollY: number): void {
  setScroll(scrollY, 4_000);
  window.dispatchEvent(new Event("scroll"));
}

describe("mapper mode", () => {
  test("land rules fire once the page settles; scroll and dwell rules when their condition holds", async () => {
    addLink("/docs", VISIBLE);
    addLink("/products/1", OFFSCREEN);
    addLink("/products/2", VISIBLE);
    addLink("/cart", VISIBLE);
    const h = start();
    await settle(200);
    expect(executor!.mapper?.version).toBe(4);
    expect(h.fetchImpl).toHaveBeenCalledWith("/pp/v1/mapper?site=t&v=4", { credentials: "same-origin" });
    expect(h.hrefs()).toEqual(["/docs"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith({ href: "/docs", source: "counter", rule: "land", via: "link", p: 0.5 });

    scrollTo(1_500); // (1500 + 768) / 4000 = 57%
    await settle(10);
    expect(h.hrefs()).toEqual(["/docs", "/products/2"]);

    await settle(10_000);
    expect(h.hrefs()).toEqual(["/docs", "/products/2", "/cart"]);
    expect(h.reportPrefetch).toHaveBeenLastCalledWith({ href: "/cart", source: "counter", rule: "dwell", via: "link", p: 0.25 });
  });

  test("at most maxPerPage rule prefetches per page view", async () => {
    addLink("/docs", VISIBLE);
    addLink("/products/2", VISIBLE);
    const h = start(undefined, { maxPerPage: 1 });
    await settle(200);
    scrollTo(1_500);
    await settle(10);
    expect(h.hrefs()).toEqual(["/docs"]);
  });

  test("a route change applies the new page's rules and cancels the old page's timers", async () => {
    addLink("/products/1", VISIBLE);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs"]);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs", "/cart", "/products/1"]);
    await settle(10_000);
    expect(h.prefetch).toHaveBeenCalledTimes(3);
  });

  test("a target already prefetched earlier in the session is covered, so no other link of that template is prefetched", async () => {
    addLink("/products/1", VISIBLE);
    addLink("/products/2", VISIBLE);
    const h = start();
    await settle(200);
    scrollTo(1_500);
    await settle(10);
    expect(h.hrefs()).toEqual(["/docs", "/products/1"]);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs", "/products/1", "/cart"]);
  });

  test("a target with no URL yet waits for the next decision point", async () => {
    served = { ...mapper, routes: { "/": [{ when: "land", prefetch: [{ route: "/products/[id]", p: 0.5 }] }] } };
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual([]);
    addLink("/products/3", OFFSCREEN);
    scrollTo(100);
    await settle(10);
    expect(h.hrefs()).toEqual(["/products/3"]);
  });

  test("keeps the query string", async () => {
    addLink("/docs?tab=api", VISIBLE);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs?tab=api"]);
  });

  test("never prefetches the current page, even when the rule targets its own template", async () => {
    resetPage("/products/1");
    addLink("/products/1", VISIBLE);
    addLink("/products/2", OFFSCREEN);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/products/2"]);
  });

  test("hovering or touching a link never prefetches it", async () => {
    const product = addLink("/products/2", VISIBLE);
    const cart = addLink("/cart", VISIBLE);
    const h = start();
    await settle(200);
    pointer("pointerover", product);
    cart.dispatchEvent(new Event("touchstart", { bubbles: true }));
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs"]);
  });
});

describe("hover and area rules", () => {
  const withRules = (rules: Mapper["routes"][string]): Mapper => ({ ...mapper, routes: { "/": rules } });

  function nav(): HTMLElement {
    const el = document.createElement("nav");
    el.innerHTML = `<a href="/docs">Docs</a><a href="/cart">Cart</a>`;
    document.body.append(el);
    for (const a of el.querySelectorAll("a")) setRect(a, VISIBLE);
    return el;
  }

  test("a hover rule fires once the pointer has rested 100 ms on a link, and prefers that link", async () => {
    served = withRules([{ when: { hover: "/products/[id]" }, prefetch: [{ route: "/products/[id]", p: 0.6 }] }]);
    addLink("/products/1", VISIBLE);
    const hovered = addLink("/products/2", VISIBLE);
    const h = start();
    await settle(200);
    pointer("pointerover", hovered);
    await settle(99);
    expect(h.hrefs()).toEqual([]);
    await settle(1);
    expect(h.hrefs()).toEqual(["/products/2"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith({ href: "/products/2", source: "counter", rule: "hover", via: "link", p: 0.6 });
  });

  test("leaving the link before 100 ms cancels the hover rule", async () => {
    served = withRules([{ when: { hover: "/cart" }, prefetch: [{ route: "/cart", p: 0.6 }] }]);
    const cart = addLink("/cart", VISIBLE);
    const other = addLink("/docs", VISIBLE);
    const h = start();
    await settle(200);
    pointer("pointerover", cart);
    await settle(60);
    pointer("pointerover", other);
    await settle(500);
    expect(h.hrefs()).toEqual([]);
  });

  test("hovering a link whose hovers rarely convert (no rule) prefetches nothing", async () => {
    served = withRules([{ when: { hover: "/cart" }, prefetch: [{ route: "/cart", p: 0.6 }] }]);
    const docs = addLink("/docs", VISIBLE);
    const h = start();
    await settle(200);
    pointer("pointerover", docs);
    await settle(1_000);
    expect(h.hrefs()).toEqual([]);
  });

  test("an area rule fires after the pointer rests 300 ms anywhere in the group", async () => {
    const el = nav();
    const id = new LinkGroups(document, compileManifest(manifest)).groupOf(el.firstElementChild)!.id;
    served = withRules([{ when: { area: id }, prefetch: [{ route: "/cart", p: 0.35 }] }]);
    const h = start();
    await settle(200);
    pointer("pointerover", el.querySelector('a[href="/docs"]')!);
    await settle(200);
    pointer("pointerover", el.querySelector('a[href="/cart"]')!);
    await settle(99);
    expect(h.hrefs()).toEqual([]);
    await settle(1);
    expect(h.hrefs()).toEqual(["/cart"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith({ href: "/cart", source: "counter", rule: "area", via: "link", p: 0.35 });
  });

  test("hover and area rules have their own budget, separate from land, scroll, and dwell rules", async () => {
    served = withRules([
      { when: "land", prefetch: [{ route: "/docs", p: 0.5 }] },
      { when: { hover: "/products/[id]" }, prefetch: [{ route: "/products/[id]", p: 0.6 }, { route: "/cart", p: 0.3 }] },
    ]);
    addLink("/docs", VISIBLE);
    addLink("/cart", VISIBLE);
    const product = addLink("/products/2", VISIBLE);
    const h = start(undefined, { maxPerPage: 1, maxIntentPerPage: 1 });
    await settle(200);
    expect(h.hrefs()).toEqual(["/docs"]);
    pointer("pointerover", product);
    await settle(100);
    expect(h.hrefs()).toEqual(["/docs", "/products/2"]);
  });
});

describe("form rules and URL sources", () => {
  const onHome = (rules: Mapper["routes"][string]): Mapper => ({ ...mapper, routes: { "/": rules } });

  function form(attrs: Record<string, string>): HTMLInputElement {
    const el = document.createElement("form");
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    const input = document.createElement("input");
    el.append(input);
    document.body.append(el);
    return input;
  }

  const focus = (el: Element) => el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  const type = (el: Element) => el.dispatchEvent(new Event("input", { bubbles: true }));

  test("a form rule fires on the first focus or input in that form, once per page view", async () => {
    served = onHome([{ when: { form: "signup" }, prefetch: [{ route: "/cart", p: 0.5 }] }]);
    const input = form({ "data-pp-form": "signup" });
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual([]);
    type(input);
    expect(h.hrefs()).toEqual(["/cart"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith({ href: "/cart", source: "counter", rule: "form", via: "static", p: 0.5 });
    focus(input);
    type(input);
    expect(h.prefetch).toHaveBeenCalledTimes(1);
  });

  test("a form without a slug is known by its action's template, and the app can name the URL", async () => {
    served = onHome([{ when: { form: "/products/[id]" }, prefetch: [{ route: "/products/[id]", p: 0.5 }] }]);
    const input = form({ action: "/products/9" });
    const resolve = vi.fn((_template: string, context: { form?: { element: HTMLFormElement } }) =>
      context.form ? `${context.form.element.getAttribute("action")}?from=form` : undefined,
    );
    const h = start(undefined, { resolve });
    await settle(200);
    focus(input);
    expect(h.hrefs()).toEqual(["/products/9?from=form"]);
    expect(resolve).toHaveBeenCalledWith("/products/[id]", expect.objectContaining({ route: "/", pathname: "/", params: {} }));
    expect(h.reportPrefetch).toHaveBeenCalledWith(expect.objectContaining({ rule: "form", via: "app" }));
  });

  test("an app URL that does not fit the predicted template is ignored", async () => {
    served = onHome([{ when: "land", prefetch: [{ route: "/products/[id]", p: 0.5 }] }]);
    const h = start(undefined, { resolve: () => "/cart" });
    await settle(200);
    expect(h.hrefs()).toEqual([]);
  });

  test("route parameters carry over to a template that shares their names", async () => {
    resetPage("/orders/42");
    served = { ...mapper, routes: { "/orders/[id]": [{ when: "land", prefetch: [{ route: "/orders/[id]/receipt", p: 0.5 }] }] } };
    const h = start(undefined, { manifest: { routes: ["/", "/orders/[id]", "/orders/[id]/receipt"] } });
    await settle(200);
    expect(h.hrefs()).toEqual(["/orders/42/receipt"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith(expect.objectContaining({ via: "params" }));
  });

  test("a page visited earlier in the session stands in when nothing else names the template", async () => {
    resetPage("/products/5");
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual([]);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(h.hrefs()).toEqual(["/cart", "/products/5"]);
    expect(h.reportPrefetch).toHaveBeenLastCalledWith({ href: "/products/5", source: "counter", rule: "land", via: "recent", p: 0.2 });
  });

  test("the pathname visitors most often chose from this page wins over the first visible link", async () => {
    served = { ...onHome([{ when: "land", prefetch: [{ route: "/products/[id]", p: 0.5 }] }]), links: { "/": { "/products/[id]": ["/products/668", "/products/661"] } } };
    addLink("/products/661", VISIBLE);
    addLink("/products/668?ref=home", OFFSCREEN);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/products/668?ref=home"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith(expect.objectContaining({ via: "link" }));
  });

  test("a learned pathname with no link on the page is still prefetched, and other pages' entries are ignored", async () => {
    served = {
      ...onHome([{ when: "land", prefetch: [{ route: "/products/[id]", p: 0.5 }] }]),
      links: { "/": { "/products/[id]": ["/products/7"] }, "/docs": { "/products/[id]": ["/products/9"] } },
    };
    addLink("/products/1", VISIBLE);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/products/7"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith(expect.objectContaining({ via: "learned" }));
  });

  test("a hovered link wins over a learned pathname", async () => {
    served = { ...onHome([{ when: { hover: "/products/[id]" }, prefetch: [{ route: "/products/[id]", p: 0.6 }] }]), links: { "/": { "/products/[id]": ["/products/7"] } } };
    const hovered = addLink("/products/2", VISIBLE);
    const h = start();
    await settle(200);
    pointer("pointerover", hovered);
    await settle(150);
    expect(h.hrefs()).toEqual(["/products/2"]);
  });

  test("a link wins over the other sources", async () => {
    served = onHome([{ when: "land", prefetch: [{ route: "/cart", p: 0.5 }] }]);
    addLink("/cart?coupon=1", OFFSCREEN);
    const h = start();
    await settle(200);
    expect(h.hrefs()).toEqual(["/cart?coupon=1"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith(expect.objectContaining({ via: "link" }));
  });
});

describe("route history", () => {
  const graph = (docs: Mapper["routes"][string]): Mapper => ({ ...mapper, method: "graph", routes: { "/docs": docs } });
  const docsLand = { when: "land" as const, prefetch: [{ route: "/cart", p: 0.4 }] };

  function links(): void {
    addLink("/cart", VISIBLE);
    addLink("/products/2", VISIBLE);
  }

  test("the rule with the longest history matching the session's is used, and the shorter one ignored", async () => {
    served = graph([
      docsLand,
      { when: "land", after: ["/"], prefetch: [{ route: "/products/[id]", p: 0.5 }] },
      { when: "land", after: ["/cart", "/"], prefetch: [{ route: "/cart", p: 0.7 }] },
    ]);
    links();
    const h = start();
    await settle(200);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(h.hrefs()).toEqual(["/products/2"]);
    expect(h.reportPrefetch).toHaveBeenCalledWith({ href: "/products/2", source: "graph", rule: "land", via: "link", p: 0.5 });
  });

  test("page shows the route, history, and matched rules, and onPrefetch gets the rule behind each prefetch", async () => {
    const fromHome = { when: "land" as const, after: ["/"], prefetch: [{ route: "/products/[id]", p: 0.5 }] };
    served = graph([docsLand, fromHome]);
    links();
    const onPrefetch = vi.fn();
    start(undefined, { onPrefetch });
    await settle(200);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(executor!.page).toEqual({ route: "/docs", history: ["/"], rules: [fromHome] });
    expect(onPrefetch).toHaveBeenCalledWith(expect.objectContaining({ href: "/products/2" }), { rule: fromHome, target: "/products/[id]" });
  });

  test("with no matching history the rule without one applies", async () => {
    served = graph([docsLand, { when: "land", after: ["/products/[id]"], prefetch: [{ route: "/products/[id]", p: 0.5 }] }]);
    links();
    const h = start();
    await settle(200);
    executor!.notifyRouteChange("/docs");
    await settle(200);
    expect(h.hrefs()).toEqual(["/cart"]);
  });

  test("a matching rule with no targets turns off the shorter rule", async () => {
    served = graph([docsLand, { when: "land", after: ["/"], prefetch: [] }]);
    links();
    const h = start();
    await settle(200);
    executor!.notifyRouteChange("/docs");
    await settle(500);
    expect(h.hrefs()).toEqual([]);
  });

  test("history survives a full page load in the same tab, and a reload does not count as a new page view", async () => {
    served = graph([docsLand, { when: "land", after: ["/"], prefetch: [{ route: "/products/[id]", p: 0.5 }] }]);
    start();
    await settle(200);
    executor!.stop();

    for (let load = 0; load < 2; load++) {
      document.body.innerHTML = "";
      window.history.replaceState(null, "", "/docs");
      links();
      const h = start();
      await settle(200);
      expect(h.hrefs()).toEqual(["/products/2"]);
      executor!.stop();
    }
  });
});

describe("off mode and fallbacks", () => {
  test("off mode never prefetches and never loads the mapper", async () => {
    addLink("/docs", VISIBLE);
    addLink("/products/2", VISIBLE);
    const h = start({ ...learningConfig, mode: "off", mapper_url: "/pp/v1/mapper" });
    await settle(200);
    scrollTo(1_500);
    await settle(10_000);
    expect(executor!.mode).toBe("off");
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.hrefs()).toEqual([]);
  });

  test("Save-Data turns prefetching off", async () => {
    vi.stubGlobal("navigator", { ...navigator, connection: { saveData: true } });
    addLink("/docs", VISIBLE);
    const h = start();
    await settle(200);
    expect(executor!.mode).toBe("off");
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.hrefs()).toEqual([]);
  });

  test("without a config the executor stays off", async () => {
    addLink("/docs", VISIBLE);
    const h = start(null);
    await settle(200);
    expect(executor!.mode).toBe("off");
    expect(h.hrefs()).toEqual([]);
  });
});
