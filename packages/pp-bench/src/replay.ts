import type { Browser, CDPSession, Locator, Page } from "playwright";
import type { PageView } from "pp-core";
import type { RouteMatcher } from "pp-sdk";
import { benchDwell, chooseAction, landingPath, mulberry32, type ActionKind, type BenchSession, type Candidate, type DwellOptions } from "./plan";
import type { PageResult, PrefetchRequest, SessionResult, StepResult } from "./stats";
import { startThrottle } from "./throttle";

/**
 * Chrome DevTools throttling presets, applied by a proxy (`startThrottle`).
 * `effectiveType` is what the page reads from `navigator.connection`, fixed so
 * the executor's network checks and Guess.js's per-connection thresholds see
 * the profile and not the machine.
 */
export const NETWORKS = {
  "4g": { effectiveType: "4g", latencyMs: 165, downloadKbps: 9000 * 0.9, uploadKbps: 1500 * 0.9 },
  "slow-3g": { effectiveType: "3g", latencyMs: 2000, downloadKbps: 500 * 0.8, uploadKbps: 500 * 0.8 },
} as const;

export type NetworkName = keyof typeof NETWORKS;

export interface ReplayOptions {
  baseUrl: string;
  network: NetworkName;
  dwell: DwellOptions;
  /** How long the pointer rests on a link, button, or submit button before clicking it. */
  hoverMs: number;
  /** How long to wait for a page's ready marker. */
  readyTimeoutMs: number;
  matcher: RouteMatcher;
  /** Where forms without an `action` go, by `data-pp-form` ID (the app's router decides). */
  formTargets: Record<string, string>;
  seed: number;
}

const READY = "data-pp-ready";

interface Tracked {
  pathname: string;
  via: PrefetchRequest["via"];
  page: number;
  bytes: number;
  started_at: number;
  finished_at?: number;
}

/** A request the destination page made for itself after the click: its document or its RSC payload. */
interface Fetched {
  pathname: string;
  page: number;
  bytes: number;
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  type?: string;
  page: number;
  phase: string;
  current: string;
  /** Epoch ms, from the browser's wall clock. */
  wall: number;
  /** The DevTools protocol's monotonic clock, in seconds, which `loadingFinished` also uses. */
  monotonic: number;
}

/**
 * Requests by page view, from the DevTools protocol (so browser-initiated
 * Speculation Rules prefetches are seen too): prefetches made while the user
 * is on a page, and what each navigation still fetched for its destination
 * after the click.
 */
class RequestLog {
  /** Index of the page view new requests belong to. */
  page = 0;
  /** `dwell` while the user is on a page; `navigating` from the click to the next ready marker. */
  phase: "dwell" | "navigating" = "navigating";
  currentPathname = "";
  private readonly sent = new Map<string, Sent>();
  private readonly extra = new Map<string, Record<string, string>>();
  readonly prefetches = new Map<string, Tracked>();
  private readonly fetched = new Map<string, Fetched>();

  constructor(private readonly origin: string) {}

  attach(cdp: CDPSession): void {
    cdp.on("Network.requestWillBeSent", (e) => {
      this.sent.set(e.requestId, {
        url: e.request.url,
        headers: lower(e.request.headers),
        type: e.type,
        page: this.page,
        phase: this.phase,
        current: this.currentPathname,
        wall: e.wallTime * 1000,
        monotonic: e.timestamp,
      });
      this.classify(e.requestId);
    });
    cdp.on("Network.requestWillBeSentExtraInfo", (e) => {
      this.extra.set(e.requestId, lower(e.headers));
      this.classify(e.requestId);
    });
    // Counted as they arrive too, so a streamed response the router cancels still has its bytes.
    cdp.on("Network.dataReceived", (e) => {
      const target = this.prefetches.get(e.requestId) ?? this.fetched.get(e.requestId);
      if (target) target.bytes += e.encodedDataLength;
    });
    cdp.on("Network.loadingFinished", (e) => {
      const p = this.prefetches.get(e.requestId);
      const sent = this.sent.get(e.requestId);
      if (p) {
        p.bytes = Math.max(p.bytes, e.encodedDataLength);
        if (sent) p.finished_at = sent.wall + (e.timestamp - sent.monotonic) * 1000;
      }
      const f = this.fetched.get(e.requestId);
      if (f) f.bytes = Math.max(f.bytes, e.encodedDataLength);
    });
  }

  private classify(id: string): void {
    const sent = this.sent.get(id);
    if (!sent || this.prefetches.has(id)) return;
    let url: URL;
    try {
      url = new URL(sent.url);
    } catch {
      return;
    }
    if (url.origin !== this.origin || url.pathname.startsWith("/pp/") || url.pathname.startsWith("/_next/")) return;
    const headers = { ...sent.headers, ...this.extra.get(id) };
    const purpose = headers["sec-purpose"] ?? headers["purpose"] ?? "";
    const pathname = normalizePathname(url.pathname);
    let via: PrefetchRequest["via"] | undefined;
    if (purpose.includes("prefetch") || sent.type === "Prefetch") via = "speculation";
    else if ("next-router-prefetch" in headers || "next-router-segment-prefetch" in headers) via = "router";
    // A full (`kind: "full"`) router prefetch is an ordinary RSC request; while the user is still on the page, it can only be a prefetch.
    else if ("rsc" in headers && sent.phase === "dwell" && pathname !== sent.current) via = "router";
    if (via) {
      this.prefetches.set(id, { pathname, via, page: sent.page, bytes: 0, started_at: sent.wall });
      // Extra headers can show later that a request first taken for the navigation's own was a prefetch.
      this.fetched.delete(id);
    } else if (!this.fetched.has(id) && sent.phase === "navigating" && pathname === sent.current && ("rsc" in headers || sent.type === "Document")) {
      this.fetched.set(id, { pathname, page: sent.page, bytes: 0 });
    }
  }

  byPage(page: number): PrefetchRequest[] {
    return [...this.prefetches.values()]
      .filter((p) => p.page === page)
      .map(({ pathname, via, bytes, started_at, finished_at }) => ({ pathname, via, bytes, started_at, ...(finished_at !== undefined ? { finished_at } : {}) }));
  }

  /** Requests the page view `page` made for its own pathname while it was loading, and their bytes. */
  fetchedFor(page: number): { requests: number; bytes: number } {
    const own = [...this.fetched.values()].filter((f) => f.page === page);
    return { requests: own.length, bytes: own.reduce((sum, f) => sum + f.bytes, 0) };
  }
}

function lower(headers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
}

/** The page a prefetch request is for: Next.js segment prefetches add a suffix to the page's pathname. */
export function normalizePathname(pathname: string): string {
  const stripped = pathname.replace(/\.segments\/.*$/, "").replace(/\.(rsc|txt)$/, "").replace(/\/index$/, "");
  return stripped === "" ? "/" : stripped.length > 1 ? stripped.replace(/\/$/, "") : stripped;
}

/** Wait for `pathname`'s ready marker; returns the epoch time it appeared, or `null` on timeout. */
async function waitReady(page: Page, pathname: string, timeoutMs: number): Promise<number | null> {
  try {
    const handle = await page.waitForFunction(
      ({ p, attr }) => {
        const el = document.querySelector(`[${attr}]`);
        return location.pathname === p && el?.getAttribute(attr) === p ? performance.timeOrigin + performance.now() : false;
      },
      { p: pathname, attr: READY },
      { polling: "raf", timeout: timeoutMs },
    );
    return (await handle.jsonValue()) as number;
  } catch {
    return null;
  }
}

async function candidates(page: Page, options: ReplayOptions): Promise<Candidate[]> {
  // No named functions inside: tsx's keepNames would wrap them in a `__name` helper the page does not have.
  const raw = await page.evaluate(() => {
    const out: { kind: "link" | "button" | "form"; index: number; href: string | null; slug: string | null; visible: boolean }[] = [];
    document.querySelectorAll("a[href]").forEach((a, index) => {
      const r = a.getBoundingClientRect();
      out.push({ kind: "link", index, href: (a as HTMLAnchorElement).href, slug: null, visible: r.width > 0 && r.height > 0 });
    });
    document.querySelectorAll("button[data-go]").forEach((b, index) => {
      const r = b.getBoundingClientRect();
      out.push({ kind: "button", index, href: new URL(b.getAttribute("data-go")!, location.href).href, slug: null, visible: r.width > 0 && r.height > 0 });
    });
    document.querySelectorAll("form").forEach((f, index) => {
      const r = f.getBoundingClientRect();
      const action = f.getAttribute("action");
      out.push({ kind: "form", index, href: action ? new URL(action, location.href).href : null, slug: f.getAttribute("data-pp-form"), visible: r.width > 0 && r.height > 0 });
    });
    return out;
  });
  const origin = new URL(options.baseUrl).origin;
  const result: Candidate[] = [];
  for (const c of raw) {
    if (!c.visible) continue;
    const href = c.href ?? (c.slug && options.formTargets[c.slug] ? new URL(options.formTargets[c.slug]!, origin).href : null);
    if (!href) continue;
    const url = new URL(href);
    if (url.origin !== origin) continue;
    const route = options.matcher.match(url.pathname);
    if (route) result.push({ kind: c.kind, index: c.index, pathname: url.pathname, route });
  }
  return result;
}

function locate(page: Page, kind: ActionKind, index: number): Locator {
  if (kind === "link") return page.locator("a[href]").nth(index);
  if (kind === "button") return page.locator("button[data-go]").nth(index);
  return page.locator("form").nth(index);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Scroll to `pct` of the page in small wheel steps over `durationMs`, as a reader would. */
async function scrollTo(page: Page, pct: number, durationMs: number): Promise<void> {
  const distance = await page.evaluate((p) => Math.max(0, (document.documentElement.scrollHeight - innerHeight) * (p / 100)), pct);
  const steps = Math.max(1, Math.round(durationMs / 100));
  for (let i = 0; i < steps && distance > 0; i++) {
    await page.mouse.wheel(0, distance / steps);
    await sleep(durationMs / steps);
  }
}

/** Focus the first field of a form and type into it, which is what the executor's `form` rules wait for. */
async function startForm(form: Locator): Promise<void> {
  const field = form.locator("input").first();
  await field.click({ timeout: 5000 });
  await field.pressSequentially("ab", { delay: 60 });
}

/** One recorded session, in a fresh browser context (so a fresh telemetry session and arm assignment). */
export async function replaySession(browser: Browser, session: BenchSession, demo: ReplayOptions): Promise<SessionResult> {
  const network = NETWORKS[demo.network];
  const throttle = await startThrottle(demo.baseUrl, network);
  const options = { ...demo, baseUrl: throttle.url };
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  // A string, not a function: tsx wraps functions in a `__name` helper the page does not have.
  await context.addInitScript(
    `(() => {
      const connection = { effectiveType: ${JSON.stringify(network.effectiveType)}, saveData: false, addEventListener() {}, removeEventListener() {}, onchange: null };
      Object.defineProperty(Navigator.prototype, "connection", { configurable: true, get: () => connection });
    })();`,
  );
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const log = new RequestLog(new URL(options.baseUrl).origin);
  log.attach(cdp);
  await cdp.send("Network.enable");

  const random = mulberry32(options.seed ^ hash(session.sid));
  const pathnames: string[] = [];
  const steps: StepResult[] = [];
  let error: string | undefined;
  try {
    const first = landingPath(session.pages[0]!);
    log.currentPathname = new URL(first, options.baseUrl).pathname;
    await page.goto(new URL(first, options.baseUrl).href, { waitUntil: "commit", timeout: options.readyTimeoutMs });
    if ((await waitReady(page, log.currentPathname, options.readyTimeoutMs)) === null) throw new Error(`${first} never became ready`);
    for (let i = 0; i < session.pages.length; i++) {
      const pv = session.pages[i]!;
      const current = log.currentPathname;
      pathnames.push(current);
      log.phase = "dwell";
      const dwell = benchDwell(pv.dwell_ms, options.dwell);
      const started = Date.now();
      if (pv.scroll_pct >= 25) await scrollTo(page, pv.scroll_pct, Math.min(1500, dwell * 0.3));
      if (pv.forms.length > 0) {
        await sleep(Math.max(0, started + dwell * 0.4 - Date.now()));
        const form = page.locator("form").first();
        if ((await form.count()) > 0) await startForm(form).catch(() => {});
      }
      await sleep(Math.max(0, started + dwell - Date.now()));

      const next = session.pages[i + 1];
      if (!next) break;
      const step = await navigate(page, log, pv, next, options, random);
      steps.push(step);
      if (step.latency_ms === null && step.action !== "goto") throw new Error(`${step.to} never became ready`);
    }
  } catch (e) {
    error = e instanceof Error ? e.message.split("\n")[0] : String(e);
  }
  // Let in-flight prefetches finish so their bytes are counted.
  await sleep(500);
  await context.close().catch(() => {});
  await throttle.close();

  const pages: PageResult[] = pathnames.map((pathname, i) => ({
    pathname,
    next_pathname: steps[i]?.to ?? null,
    prefetches: log.byPage(i),
  }));
  // Step i leaves page view i for page view i + 1.
  steps.forEach((step, i) => {
    const own = log.fetchedFor(i + 1);
    step.fetched_after_click = own.requests;
    step.bytes_after_click = own.bytes;
  });
  return { sid: session.sid, pages, steps, ...(error ? { error } : {}) };
}

async function navigate(page: Page, log: RequestLog, pv: PageView, next: PageView, options: ReplayOptions, random: () => number): Promise<StepResult> {
  const from = log.currentPathname;
  const recorded = pv.trigger ?? "none";
  const choice = chooseAction(await candidates(page, options), next, from, pv.trigger, random);
  const prefetchedBefore = (to: string) => log.byPage(log.page).some((p) => p.pathname === to);

  if (choice) {
    const target = locate(page, choice.kind, choice.index);
    try {
      let clickable = target;
      if (choice.kind === "form") {
        if ((await target.locator("input").first().inputValue().catch(() => "")) === "") await startForm(target);
        clickable = target.locator('button:not([type="button"]), input[type="submit"]').first();
      }
      await clickable.hover({ timeout: 5000 });
      await sleep(options.hoverMs);
      await page.evaluate(() => ((window as unknown as { __ppBench: number }).__ppBench = 1));
      const prefetched = prefetchedBefore(choice.pathname);
      log.phase = "navigating";
      log.page++;
      log.currentPathname = choice.pathname;
      const t0 = Date.now();
      await clickable.click({ timeout: 5000, noWaitAfter: true });
      const ready = await waitReady(page, choice.pathname, options.readyTimeoutMs);
      const arrived = await page
        .evaluate(() => ({
          soft: (window as unknown as { __ppBench?: number }).__ppBench === 1,
          delivery: (performance.getEntriesByType("navigation")[0] as (PerformanceEntry & { deliveryType?: string }) | undefined)?.deliveryType ?? "",
        }))
        .catch(() => ({ soft: false, delivery: "" }));
      return {
        from,
        to: choice.pathname,
        route: choice.route,
        exact: choice.pathname === next.path,
        recorded_trigger: recorded,
        action: choice.kind,
        hard: !arrived.soft,
        latency_ms: ready === null ? null : Math.max(0, Math.round(ready - t0)),
        clicked_at: t0,
        prefetched,
        ...(arrived.soft ? {} : { served_from_prefetch: arrived.delivery === "navigational-prefetch" }),
      };
    } catch {
      // The element could not be hovered or clicked (covered, detached); load the next page instead.
      if (log.currentPathname !== from) log.page--;
      log.currentPathname = from;
    }
  }

  const to = new URL(landingPath(next), options.baseUrl);
  const prefetched = prefetchedBefore(to.pathname);
  log.phase = "navigating";
  log.page++;
  log.currentPathname = to.pathname;
  await page.goto(to.href, { waitUntil: "commit", timeout: options.readyTimeoutMs });
  const ready = await waitReady(page, to.pathname, options.readyTimeoutMs);
  if (ready === null) throw new Error(`${to.pathname} never became ready`);
  return { from, to: to.pathname, route: next.route, recorded_trigger: recorded, action: "goto", hard: true, latency_ms: null, prefetched };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
