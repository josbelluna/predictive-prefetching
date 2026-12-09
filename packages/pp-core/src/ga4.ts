import type { NavTrigger, Route } from "pp-sdk";
import type { StoredEvent } from "./pageviews";

/**
 * Converts the public GA4 sample of the Google Merchandise Store
 * (`bigquery-public-data.ga4_obfuscated_sample_ecommerce`, exported with
 * `packages/pp-server/sql/ga4-export.sql`) into stored telemetry rows over the
 * demo app's routes, so the real sessions run through the same page views,
 * predictors, compiler, and evaluator as the demo's own telemetry.
 *
 * What is real: the order of pages in a session, the time on each page, the
 * 90% scroll event, and the device class. What is inferred: the checkout
 * forms (from the e-commerce events), the trigger of each navigation, and
 * checkout pages that the export does not record as page views. Hovers and
 * link groups are not in GA4, so the converted sessions have none.
 */

/** One exported GA4 event. `bq` writes integers as strings, so both are accepted. */
export interface Ga4Row {
  user_pseudo_id: string;
  ga_session_id: number | string | null;
  /** Microseconds since the epoch. */
  event_timestamp: number | string;
  event_name: string;
  page_location: string | null;
  page_title?: string | null;
  engagement_time_msec?: number | string | null;
  device_category?: string | null;
}

export interface Ga4Page {
  route: Route;
  path: string;
}

export interface Ga4Stats {
  /** GA4 sessions (user and `ga_session_id`) in the export. */
  sessions_in: number;
  /** Sessions written; a GA4 session is split where it leaves the mapped pages. */
  sessions_out: number;
  pageviews: number;
  /** Rows without a user or session ID. */
  rows_without_session: number;
  /** Page views whose URL maps to no demo route; each ends the session part before it. */
  unmapped_pageviews: number;
  /** Page views of the demo pathname already on screen (reloads, URL variants), merged into it. */
  repeated_pageviews: number;
  /** Checkout pages added because an e-commerce event showed the user reached them. */
  inferred_pageviews: number;
  forms: Record<string, number>;
  triggers: Partial<Record<NavTrigger, number>>;
  /** Unmapped paths, most viewed first (at most 20), to check the mapping against. */
  top_unmapped: [string, number][];
}

export interface Ga4Options {
  site?: string;
}

const HOST = /(^|\.)googlemerchandisestore\.com$/i;
/** Host and pathname of an absolute URL, without the query string or fragment. */
const URL_PARTS = /^https?:\/\/([^/?#]+)([^?#]*)/i;
const CATEGORY_TITLE = /\|\s*Google Merchandise Store\s*$/i;
/**
 * The shop's first path segment, `Google+Redesign`, and the variants the
 * sample's obfuscation produced (`Google+Greenesign`, `Google+RMG+Redesign`,
 * `Google Redesign`).
 */
const SHOP_ROOT = /^google(\+|%20| )(\S+(\+|%20| ))*\S*esign$/i;
/** Product names start with a brand; collection names do not. */
const BRAND = /^(google|youtube|android|chrome|noogler|super\+g|waze|gboard|stan\+and\+friends|#iamremarkable)\b/i;

/** The demo route and pathname for a store page, or `undefined` for pages the demo has no route for. */
export function routeOfGa4(location: string | null | undefined, title?: string | null): Ga4Page | undefined {
  const url = location ? URL_PARTS.exec(location) : null;
  if (!url || !HOST.test(url[1]!.replace(/:\d+$/, ""))) return undefined;
  const pathname = url[2] || "/";
  const path = pathname.replace(/\/+$/, "").toLowerCase() || "/";

  if (path === "/" || path === "/store.html" || path === "/home") return { route: "/", path: "/" };
  if (path === "/basket.html" || path === "/cart" || path === "/shop.axd/cart") return { route: "/cart", path: "/cart" };
  if (path.includes("ordercompleted") || path.includes("confirmation")) return undefined;
  if (path.includes("payment")) return { route: "/checkout/payment", path: "/checkout/payment" };
  if (path.includes("review")) return { route: "/checkout/review", path: "/checkout/review" };
  if (path.includes("checkout") || path.includes("yourinfo") || path.includes("shipping")) {
    return { route: "/checkout/shipping", path: "/checkout/shipping" };
  }

  const segments = pathname.split("/").filter(Boolean);
  if (!segments[0] || !SHOP_ROOT.test(segments[0])) return undefined;
  const rest = segments.slice(1);
  if (rest.length === 0 || (rest.length === 1 && rest[0]!.toLowerCase() === "shop+by+brand")) return { route: "/shop", path: "/shop" };
  if (isProduct(rest, title)) return { route: "/products/[id]", path: `/products/${slug(rest.at(-1)!)}` };
  return { route: "/shop/[category]", path: `/shop/${slug(rest.join("-"))}` };
}

function isProduct(rest: string[], title: string | null | undefined): boolean {
  const usable = title && title !== "(not set)" && !title.startsWith("(data deleted)") && title.trim() !== "";
  if (usable) return !CATEGORY_TITLE.test(title) && title !== "Home";
  return rest.length >= 2 && BRAND.test(rest.at(-1)!);
}

function slug(segment: string): string {
  let s = segment;
  try {
    s = decodeURIComponent(segment.replace(/\+/g, " "));
  } catch {
    // A malformed escape: keep the raw segment.
  }
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "item";
}

/** The checkout step each e-commerce event leads to, and the form it submits on the page it fires on. */
const STEPS: Record<string, { from: Route; form: string; to: Route }> = {
  begin_checkout: { from: "/cart", form: "checkout", to: "/checkout/shipping" },
  add_shipping_info: { from: "/checkout/shipping", form: "/checkout/payment", to: "/checkout/payment" },
  add_payment_info: { from: "/checkout/payment", form: "/checkout/review", to: "/checkout/review" },
};

/** Events at the same microsecond: the ones that belong to the page being left come first. */
const TIE_ORDER: Record<string, number> = {
  user_engagement: 0,
  add_to_cart: 1,
  begin_checkout: 1,
  add_shipping_info: 1,
  add_payment_info: 1,
  purchase: 1,
  page_view: 2,
  scroll: 3,
};

interface Page extends Ga4Page {
  location: string;
  t: number;
  lastT: number;
  scrollT?: number;
  forms: Map<string, number>;
  addedToCart: boolean;
  /** Added from an e-commerce event rather than a page view. */
  inferred: boolean;
}

export function convertGa4(rows: Iterable<Ga4Row>, options: Ga4Options = {}): { rows: StoredEvent[]; stats: Ga4Stats } {
  const site = options.site ?? "ga4";
  const stats: Ga4Stats = {
    sessions_in: 0,
    sessions_out: 0,
    pageviews: 0,
    rows_without_session: 0,
    unmapped_pageviews: 0,
    repeated_pageviews: 0,
    inferred_pageviews: 0,
    forms: {},
    triggers: {},
    top_unmapped: [],
  };
  const unmapped = new Map<string, number>();

  const sessions = new Map<string, Ga4Row[]>();
  for (const row of rows) {
    if (!row.user_pseudo_id || row.ga_session_id === null || row.ga_session_id === undefined) {
      stats.rows_without_session++;
      continue;
    }
    const key = `${row.user_pseudo_id}:${row.ga_session_id}`;
    const list = sessions.get(key);
    if (list) list.push(row);
    else sessions.set(key, [row]);
  }
  stats.sessions_in = sessions.size;

  const out: StoredEvent[] = [];
  for (const [key, events] of sessions) {
    events.sort((a, b) => micros(a) - micros(b) || (TIE_ORDER[a.event_name] ?? 9) - (TIE_ORDER[b.event_name] ?? 9));
    const device = (events.find((e) => e.device_category)?.device_category ?? "unknown").toLowerCase();
    const parts: Page[][] = [];
    let part: Page[] = [];
    const endPart = () => {
      if (part.length > 0) parts.push(part);
      part = [];
    };

    for (const e of events) {
      const ms = Math.floor(micros(e) / 1000);
      const current = part.at(-1);
      if (current) current.lastT = Math.max(current.lastT, ms);
      switch (e.event_name) {
        case "page_view": {
          const page = routeOfGa4(e.page_location, e.page_title);
          if (!page) {
            stats.unmapped_pageviews++;
            const path = pathOf(e.page_location);
            unmapped.set(path, (unmapped.get(path) ?? 0) + 1);
            endPart();
            break;
          }
          if (current && current.inferred && current.route === page.route) {
            current.inferred = false;
            stats.inferred_pageviews--;
            current.location = e.page_location!;
            break;
          }
          // URLs that differ only in what the demo drops (query, case, obfuscated shop root) are one demo page.
          if (current && current.path === page.path) {
            stats.repeated_pageviews++;
            break;
          }
          part.push(newPage(page, e.page_location!, ms, false));
          break;
        }
        case "scroll":
          if (current && current.scrollT === undefined) current.scrollT = ms;
          break;
        case "add_to_cart":
          if (current) current.addedToCart = true;
          break;
        default: {
          const step = STEPS[e.event_name];
          if (!step || !current) break;
          if (current.route === step.from && !current.forms.has(step.form)) current.forms.set(step.form, ms);
          if (current.route !== step.to) {
            part.push(newPage({ route: step.to, path: step.to }, step.to, ms + 1, true));
            stats.inferred_pageviews++;
          }
        }
      }
    }
    endPart();

    parts.forEach((pages, i) => {
      const sid = uuidOf(`${key}#${i}`);
      const start = pages[0]!.t;
      let seq = 0;
      const row = (t: number, event: object) =>
        out.push({ v: 2, site, sid, device, received_at: new Date(t).toISOString(), seq: seq++, t: t - start, ...event } as StoredEvent);

      pages.forEach((page, j) => {
        const prev = pages[j - 1];
        const next = pages[j + 1];
        stats.pageviews++;
        row(page.t, { type: "pageview", route: page.route, prev_route: prev?.route ?? null, nav_type: j === 0 ? "initial" : "push", path: page.path });
        if (page.scrollT !== undefined) row(Math.max(page.t, page.scrollT), { type: "scroll", route: page.route, depth_pct: 90 });
        for (const [form, t] of page.forms) {
          row(Math.max(page.t, t), { type: "form", route: page.route, form });
          stats.forms[form] = (stats.forms[form] ?? 0) + 1;
        }
        if (next) {
          const trigger = triggerOf(page, next);
          stats.triggers[trigger] = (stats.triggers[trigger] ?? 0) + 1;
          row(Math.max(page.t, next.t), { type: "navigation", route: page.route, to_route: next.route, trigger, hard: false, was_prefetched: false, latency_ms: null });
        } else if (page.lastT > page.t) {
          // The page views builder bounds the dwell of a session's last page by its last row.
          row(page.lastT, { type: "scroll", route: page.route, depth_pct: page.scrollT !== undefined && page.scrollT <= page.lastT ? 90 : 0 });
        }
      });
      stats.sessions_out++;
    });
  }

  stats.top_unmapped = [...unmapped].sort((a, b) => b[1] - a[1]).slice(0, 20);
  return { rows: out, stats };
}

/** A submitted checkout form leads to its step; the store's other route changes without a link are buttons. */
function triggerOf(page: Page, next: Page): NavTrigger {
  for (const form of page.forms.keys()) {
    if (STEPS_BY_FORM.get(form) === next.route) return "form";
  }
  if (next.inferred) return "programmatic";
  if (page.addedToCart && next.route === "/cart") return "programmatic";
  return "click";
}

const STEPS_BY_FORM = new Map(Object.values(STEPS).map((s) => [s.form, s.to]));

function newPage(page: Ga4Page, location: string, t: number, inferred: boolean): Page {
  return { ...page, location, t, lastT: t, forms: new Map(), addedToCart: false, inferred };
}

function micros(row: Ga4Row): number {
  return Number(row.event_timestamp);
}

function pathOf(location: string | null): string {
  if (!location) return "(none)";
  return URL_PARTS.exec(location)?.[2] || location.slice(0, 80);
}

/** A UUID-shaped, deterministic ID (two 64-bit FNV-1a hashes), so a re-run gives the same sessions. */
export function uuidOf(key: string): string {
  const hex = fnv64(key, 0xcbf29ce484222325n) + fnv64(key, 0x84222325cbf29ce4n);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function fnv64(key: string, seed: bigint): string {
  let h = seed;
  for (let i = 0; i < key.length; i++) {
    h ^= BigInt(key.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}
