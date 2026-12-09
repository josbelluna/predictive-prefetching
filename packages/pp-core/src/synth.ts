import { fillTemplate, groupId, templateParams, type Route } from "pp-sdk";
import type { StoredEvent } from "./pageviews";

/**
 * Synthetic sessions over the demo app's routes, so the mapper pipeline can
 * run before real traffic exists.
 * Next-page choices depend on how far the user scrolled, how long they
 * stayed, and (on desktop) which link groups they rested in, so scroll,
 * dwell, and area rules have something to find. Desktop users also hover
 * links they never click, and hover the link they do click, so hover rules
 * only appear for links whose hovers usually turn into clicks. One page
 * depends on the previous route, so the graph predictor has a history rule
 * to find. Users who start the cart's checkout form usually go on to
 * checkout, so there is a form rule to find, and the checkout steps are
 * reached by buttons rather than links. The numbers are illustrative, not
 * measured.
 *
 * Page views also carry pathnames, drawn from their own random stream so the
 * template-level sessions do not depend on them. Each docs section favours
 * different pages, each product leads to different related products, and a
 * few pathnames take most of the traffic to each template, so `pathReport`
 * has both effects to find.
 */

type Choice = [Route | null, number];

/** Forms on each page, by ID, with the share of page views that start them. */
const FORMS: Partial<Record<Route, [string, number][]>> = {
  "/cart": [["checkout", 0.15]],
  "/checkout/shipping": [["/checkout/payment", 0.8]],
  "/checkout/payment": [["/checkout/review", 0.8]],
};

interface PageContext {
  scroll: number;
  dwellMs: number;
  /** Labels of the groups the pointer rested in. */
  rested: Set<string>;
  /** IDs of the forms the user started. */
  forms: Set<string>;
  /** The previous page's route, so the route history matters on some pages. */
  prev: Route | null;
}

const TOPNAV: Route[] = ["/", "/docs", "/shop", "/news", "/cart", "/docs/[section]", "/shop/[category]"];

/** Link groups on each page, by `data-pp-zone` label, as the demo app renders them. */
function layout(route: Route): Record<string, Route[]> {
  const groups: Record<string, Route[]> = { topnav: TOPNAV };
  switch (route) {
    case "/":
      return { ...groups, sidebar: ["/docs", "/shop", "/news"], grid: ["/products/[id]"] };
    case "/shop":
      return { ...groups, sidebar: ["/shop/[category]"], grid: ["/shop/[category]"] };
    case "/shop/[category]":
      return { ...groups, sidebar: ["/shop/[category]"], grid: ["/products/[id]"] };
    case "/products/[id]":
      return { ...groups, sidebar: ["/shop/[category]"], grid: ["/products/[id]"] };
    case "/docs":
    case "/docs/[section]":
    case "/docs/[section]/[page]":
      return { ...groups, sidebar: ["/docs/[section]/[page]"] };
    case "/news":
    case "/news/[category]":
      return { ...groups, sidebar: ["/news/[category]"] };
    default:
      return groups;
  }
}

const EXIT = null;

const ENTRY: Choice[] = [
  ["/", 0.35],
  ["/docs/[section]/[page]", 0.2],
  ["/shop/[category]", 0.15],
  ["/products/[id]", 0.1],
  ["/news", 0.1],
  ["/docs", 0.1],
];

function nextChoices(route: Route, { scroll, dwellMs, rested, forms, prev }: PageContext): Choice[] {
  switch (route) {
    case "/":
      if (rested.has("sidebar")) return [["/news", 0.45], ["/docs", 0.25], ["/shop", 0.1], [EXIT, 0.2]];
      return scroll >= 50
        ? [["/products/[id]", 0.35], ["/shop", 0.25], ["/docs", 0.1], [EXIT, 0.3]]
        : [["/shop", 0.45], ["/docs", 0.25], ["/news", 0.15], [EXIT, 0.15]];
    case "/shop":
      return [["/shop/[category]", 0.75], ["/", 0.1], [EXIT, 0.15]];
    case "/shop/[category]":
      // Users back from a product page have often made up their mind.
      if (prev === "/products/[id]") return [["/cart", 0.4], ["/products/[id]", 0.35], [EXIT, 0.25]];
      return scroll >= 50
        ? [["/products/[id]", 0.75], ["/shop/[category]", 0.1], [EXIT, 0.15]]
        : [["/products/[id]", 0.5], ["/shop/[category]", 0.25], [EXIT, 0.25]];
    case "/products/[id]":
      if (rested.has("grid")) return [["/products/[id]", 0.65], ["/cart", 0.1], [EXIT, 0.25]];
      return scroll >= 75
        ? [["/cart", 0.5], ["/products/[id]", 0.25], [EXIT, 0.25]]
        : [["/products/[id]", 0.4], ["/shop/[category]", 0.2], ["/cart", 0.05], [EXIT, 0.35]];
    case "/cart":
      if (forms.has("checkout")) return [["/checkout/shipping", 0.9], [EXIT, 0.1]];
      return [["/checkout/shipping", 0.03], ["/products/[id]", 0.35], [EXIT, 0.62]];
    case "/checkout/shipping":
      return forms.has("/checkout/payment") ? [["/checkout/payment", 0.85], ["/cart", 0.05], [EXIT, 0.1]] : [["/checkout/payment", 0.1], [EXIT, 0.9]];
    case "/checkout/payment":
      return forms.has("/checkout/review") ? [["/checkout/review", 0.85], ["/cart", 0.05], [EXIT, 0.1]] : [["/checkout/review", 0.1], [EXIT, 0.9]];
    case "/docs":
      return [["/docs/[section]", 0.8], [EXIT, 0.2]];
    case "/docs/[section]":
      return [["/docs/[section]/[page]", 0.85], [EXIT, 0.15]];
    case "/docs/[section]/[page]":
      if (rested.has("sidebar")) return [["/docs/[section]/[page]", 0.6], ["/docs/[section]", 0.1], [EXIT, 0.3]];
      if (scroll >= 75 && dwellMs >= 10_000) return [["/docs/[section]/[page]", 0.7], [EXIT, 0.3]];
      return [["/docs/[section]/[page]", 0.03], ["/docs/[section]", 0.2], [EXIT, 0.77]];
    case "/news":
      return [["/news/[category]", 0.7], [EXIT, 0.3]];
    case "/news/[category]":
      return [["/news/[category]", 0.5], ["/", 0.1], [EXIT, 0.4]];
    default:
      return [[EXIT, 1]];
  }
}

const SECTIONS = ["getting-started", "guides", "api", "faq"];
const DOC_PAGES = ["intro", "install", "config", "routing", "data", "deploy", "testing", "errors", "upgrade", "cli", "plugins", "glossary"];
const CATEGORIES = ["shoes", "shirts", "hats", "bags", "watches"];
const PRODUCTS_PER_CATEGORY = 20;
const NEWS = ["releases", "community", "events"];

/** Earlier items much more likely, as in a Zipf distribution with exponent 1.2. */
function zipf<T>(items: readonly T[], rnd: () => number): T {
  return pick(items.map((item, i): [T, number] => [item, 1 / (i + 1) ** 1.2]), rnd);
}

/** `items` starting at `offset`, wrapping around. */
const rotate = <T>(items: readonly T[], offset: number) => items.map((_, i) => items[(i + offset) % items.length]!);

function productsOf(category: number): string[] {
  return Array.from({ length: PRODUCTS_PER_CATEGORY }, (_, i) => String((category + 1) * 100 + i + 1));
}

/** A pathname for `route`, given the current page's parameters; never the current pathname. */
function pathFor(route: Route, current: Readonly<Record<string, string>>, currentPath: string | null, rnd: () => number): string {
  for (let attempt = 0; ; attempt++) {
    const path = fillTemplate(route, paramsFor(route, current, rnd))!;
    if (path !== currentPath || attempt >= 20) return path;
  }
}

function paramsFor(route: Route, current: Readonly<Record<string, string>>, rnd: () => number): Record<string, string> {
  switch (route) {
    case "/docs/[section]":
      return { section: current.section ?? zipf(SECTIONS, rnd) };
    case "/docs/[section]/[page]": {
      const section = current.section ?? zipf(SECTIONS, rnd);
      return { section, page: zipf(rotate(DOC_PAGES, 3 * SECTIONS.indexOf(section)), rnd) };
    }
    case "/shop/[category]":
      return { category: zipf(CATEGORIES, rnd) };
    case "/products/[id]": {
      if (current.category !== undefined) return { id: zipf(productsOf(CATEGORIES.indexOf(current.category)), rnd) };
      if (current.id !== undefined) {
        // Related products: the same category, in an order that depends on the product.
        const id = Number(current.id);
        return { id: zipf(rotate(productsOf(Math.floor(id / 100) - 1), (id * 7) % PRODUCTS_PER_CATEGORY), rnd) };
      }
      return { id: zipf(productsOf(Math.floor(rnd() * CATEGORIES.length)), rnd) };
    }
    case "/news/[category]":
      return { category: zipf(NEWS, rnd) };
    default:
      return {};
  }
}

export function seededRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function pick<T>(choices: [T, number][], rnd: () => number): T {
  const total = choices.reduce((sum, [, w]) => sum + w, 0);
  let r = rnd() * total;
  for (const [route, w] of choices) {
    r -= w;
    if (r <= 0) return route;
  }
  return choices.at(-1)![0];
}

function uuid(rnd: () => number): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(rnd() * 16).toString(16)).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export interface SynthOptions {
  sessions: number;
  seed?: number;
  site?: string;
  /** Sessions start one after another, `spacingMs` apart, ending now. */
  spacingMs?: number;
  now?: Date;
}

export function synthesize(options: SynthOptions): StoredEvent[] {
  const { sessions, seed = 1, site = "demo", spacingMs = 60_000, now = new Date() } = options;
  const rnd = seededRandom(seed);
  const pathRnd = seededRandom(seed * 7919 + 17);
  const rows: StoredEvent[] = [];
  const firstStart = now.getTime() - sessions * spacingMs;

  for (let i = 0; i < sessions; i++) {
    const sid = uuid(rnd);
    const device = rnd() < 0.7 ? "desktop" : "mobile";
    const startMs = firstStart + i * spacingMs;
    let seq = 0;
    let t = 0;
    const row = <E extends object>(event: E) =>
      rows.push({ v: 2, site, sid, device, received_at: new Date(startMs + t).toISOString(), seq: seq++, t, ...event } as unknown as StoredEvent);

    let route: Route | null = pick(ENTRY, rnd);
    let prev: Route | null = null;
    let path: string | null = null;
    for (let page = 0; route !== null && page < 25; page++) {
      path = pathFor(route, (path !== null && prev !== null && templateParams(prev, path)) || {}, path, pathRnd);
      row({ type: "pageview", route, prev_route: prev, nav_type: page === 0 ? "initial" : "push", path });
      const groups = Object.entries(layout(route)).map(([label, routes]) => ({ label, id: groupId(label, routes), routes }));
      const scroll = Math.round(100 * rnd());
      const dwellMs = Math.round(1_000 + scroll * 150 * (0.5 + rnd()) + rnd() * 8_000);
      const start = t;
      for (let depth = Math.min(20, scroll); ; depth = Math.min(scroll, depth + 25)) {
        row({ type: "scroll", route, depth_pct: depth });
        if (depth >= scroll) break;
        t += Math.round(dwellMs / 6);
      }
      const rested = new Set<string>();
      if (device === "desktop") {
        for (const g of groups) {
          if (rnd() >= 0.3) continue;
          const dwell = Math.round(150 + rnd() * 2_000);
          if (dwell >= 300) rested.add(g.label);
          row({ type: "area", route, group: g.id, dwell_ms: dwell });
        }
        // Hovers on the way to somewhere else, mostly not followed by a click.
        const hoverable = groups.flatMap((g) => g.routes);
        for (let k = Math.floor(rnd() * 3); k > 0; k--) {
          row({ type: "hover", route, target_route: hoverable[Math.floor(rnd() * hoverable.length)]!, dwell_ms: Math.round(60 + rnd() * 500) });
        }
      }
      const forms = new Set<string>();
      for (const [form, share] of FORMS[route] ?? []) {
        if (rnd() >= share) continue;
        forms.add(form);
        row({ type: "form", route, form });
      }
      const next = pick(nextChoices(route, { scroll, dwellMs, rested, forms, prev }), rnd);
      t = start + dwellMs;
      // The checkout steps are buttons: a submitted form, or a click the app turns into a route change.
      const button = route.startsWith("/checkout/") || (route === "/cart" && next === "/checkout/shipping");
      if (next !== null && device === "desktop" && !button) row({ type: "hover", route, target_route: next, dwell_ms: Math.round(80 + rnd() * 400) });
      if (next !== null) {
        const trigger = !button ? "click" : forms.size > 0 ? "form" : "programmatic";
        row({ type: "navigation", route, to_route: next, trigger, hard: false, was_prefetched: false, latency_ms: 200 });
        t += 200;
      }
      prev = route;
      route = next;
    }
  }
  return rows;
}
