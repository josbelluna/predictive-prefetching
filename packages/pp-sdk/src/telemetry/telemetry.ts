import { afterFrames, onIdle, type Cancel } from "../util/idle";
import { Batcher, type PackedBatch } from "./batcher";
import { AreaCollector } from "./collectors/area";
import type { Collector, CollectorContext, HideReason, ResolvedLink } from "./collectors/context";
import { FormCollector } from "./collectors/form";
import { HoverCollector } from "./collectors/hover";
import { LifecycleCollector } from "./collectors/lifecycle";
import { NavigationTracker } from "./collectors/navigation";
import { PrefetchCollector, type PrefetchReport } from "./collectors/prefetch";
import { ScrollCollector } from "./collectors/scroll";
import { fetchConfig, sampleSession } from "./config";
import { LinkGroups } from "./groups";
import { DEFAULT_LIMITS, type TelemetryLimits } from "./limits";
import { compileManifest, type RouteManifest, type RouteMatcher } from "./manifest";
import { PendingEvents } from "./pending";
import {
  SCHEMA_VERSION,
  type EventPayload,
  type EventType,
  type NavType,
  type Route,
  type SiteConfig,
  type TelemetryEvent,
} from "./schema";
import { Session } from "./session";
import { createDefaultTransport, type SendMode, type Transport } from "./transport";

export interface TelemetryOptions {
  /** Site ID sent with every batch and config request. */
  site: string;
  manifest: RouteManifest;
  /** Same-origin prefix that proxies to pp-server. Default `/pp`. */
  endpoint?: string;
  /** Stripped from pathnames before matching, as in Next.js `basePath`. */
  basePath?: string;
  /** Attribute that pages render once their main content is in place. Default `data-pp-ready`. */
  readyAttribute?: string;
  /** Use this config instead of fetching `GET /v1/config`. */
  config?: SiteConfig;
  limits?: Partial<TelemetryLimits>;
  transport?: Transport;
  fetch?: typeof fetch;
  random?: () => number;
  /** Defaults to the global `window`. */
  window?: Window;
  /** Called for every event as it enters the upload buffer (debugging, demos). */
  onEvent?: (event: TelemetryEvent) => void;
  /** Called for every batch as it is handed to the transport. */
  onBatch?: (batch: PackedBatch, mode: SendMode) => void;
  /** Start even when `navigator.webdriver` is set, for end-to-end tests of the demo. Default `false`. */
  allowAutomation?: boolean;
}

export interface Telemetry {
  /** Session ID, once started. */
  readonly sid: string | undefined;
  /** Resolves with the site config (or `undefined` if it could not be loaded) after `start()`. */
  readonly config: Promise<SiteConfig | undefined>;
  /**
   * Attach listeners and emit the initial page view. Does nothing outside a
   * browser, under automation (`navigator.webdriver`), or with Global Privacy
   * Control on; `config` then resolves to `undefined`, which keeps the executor off.
   */
  start(): void;
  /**
   * Tell the SDK that the active route changed (soft navigation). `pathname`
   * may be a path or URL; only its normalized pathname is used.
   */
  notifyRouteChange(pathname: string, options?: { navType?: Exclude<NavType, "initial"> }): void;
  /** Mark the current page as ready, for pages that do not render the ready attribute. */
  markReady(): void;
  /** Record a prefetch issued by the executor. */
  reportPrefetch(report: PrefetchReport): void;
  /** Upload buffered events now. */
  flush(): void;
  /** Detach everything and send what is buffered. */
  stop(): void;
}

const noop: Cancel = () => {};

export function createTelemetry(options: TelemetryOptions): Telemetry {
  const matcher = compileManifest(options.manifest, options.basePath ? { basePath: options.basePath } : {});
  let runtime: Runtime | undefined;
  let resolveConfig: (config: SiteConfig | undefined) => void = () => {};
  const config = new Promise<SiteConfig | undefined>((resolve) => {
    resolveConfig = resolve;
  });

  return {
    get sid() {
      return runtime?.session.sid;
    },
    config,
    start() {
      if (runtime) return;
      const win = options.window ?? (typeof window === "undefined" ? undefined : window);
      if (!win) return;
      if (excluded(win.navigator, options.allowAutomation === true)) {
        resolveConfig(undefined);
        return;
      }
      runtime = new Runtime(options, matcher, win, resolveConfig);
      runtime.start();
    },
    notifyRouteChange(pathname, opts) {
      runtime?.notifyRouteChange(pathname, opts?.navType ?? "push");
    },
    markReady() {
      runtime?.nav.markReady();
    },
    reportPrefetch(report) {
      runtime?.prefetch.report(report);
    },
    flush() {
      runtime?.batcher.flush("fetch");
    },
    stop() {
      runtime?.stop();
    },
  };
}

class Runtime {
  readonly session: Session;
  readonly batcher: Batcher;
  readonly nav: NavigationTracker;
  readonly prefetch: PrefetchCollector;
  private readonly ctx: CollectorContext;
  private readonly collectors: Collector[];
  private readonly limits: TelemetryLimits;
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly random: () => number;
  private active = true;
  private route: Route | undefined;
  private pathname: string | undefined;
  private cancelSettle: Cancel = noop;
  private cancelConfig: Cancel = noop;

  constructor(
    private readonly options: TelemetryOptions,
    private readonly matcher: RouteMatcher,
    private readonly win: Window,
    private readonly resolveConfig: (config: SiteConfig | undefined) => void,
  ) {
    const perf = win.performance;
    const now = () => perf.now();
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.endpoint = (options.endpoint ?? "/pp").replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? win.fetch?.bind(win);
    this.random = options.random ?? Math.random;
    this.session = Session.open(sessionStorageOf(win), perf, this.random);

    this.batcher = new Batcher({
      limits: this.limits,
      url: `${this.endpoint}/v1/events`,
      envelope: () => ({ v: SCHEMA_VERSION, site: options.site, sid: this.session.sid }),
      transport: options.transport ?? createDefaultTransport(this.fetchImpl, win.navigator),
      now,
      scheduleIdle: (cb) => onIdle(win, cb),
      ...(options.onBatch ? { onSend: options.onBatch } : {}),
    });
    const pending = new PendingEvents((event) => this.emit(event));
    const doc = win.document;

    this.ctx = {
      win,
      doc,
      limits: this.limits,
      matcher,
      pending,
      groups: new LinkGroups(doc, matcher),
      prefetched: new Set(),
      now,
      route: () => this.route,
      pathname: () => this.pathname,
      event: (type, payload, at) => this.buildEvent(type, payload, at),
      emit: (event) => this.emit(event),
      resolveLink: (target) => this.resolveLink(target),
      resolveHref: (href) => {
        const pathname = matcher.resolve(href, doc.baseURI);
        return pathname === undefined ? undefined : { pathname, route: matcher.match(pathname) };
      },
    };

    this.nav = new NavigationTracker(this.ctx, options.readyAttribute ?? "data-pp-ready");
    this.prefetch = new PrefetchCollector(this.ctx);
    this.collectors = [
      this.nav,
      new ScrollCollector(this.ctx),
      new HoverCollector(this.ctx),
      new AreaCollector(this.ctx),
      new FormCollector(this.ctx),
      this.prefetch,
      new LifecycleCollector(this.ctx, {
        hide: (reason) => this.onHide(reason),
        show: (restored) => this.onShow(restored),
      }),
    ];
  }

  start(): void {
    for (const c of this.collectors) c.start();
    const initial = this.matcher.resolve(this.win.location.href, this.win.location.href);
    if (initial !== undefined) this.changeRoute(initial, "initial");
    this.loadConfig();
  }

  stop(): void {
    if (!this.active) return;
    this.cancelConfig();
    this.cancelSettle();
    for (const c of this.collectors) c.stop();
    this.ctx.pending.settleAll();
    this.batcher.flush("beacon");
    this.active = false;
    this.batcher.dispose();
  }

  notifyRouteChange(href: string, navType: Exclude<NavType, "initial">): void {
    if (!this.active) return;
    const pathname = this.matcher.resolve(href, this.win.location.href);
    if (pathname !== undefined) this.changeRoute(pathname, navType);
  }

  private loadConfig(): void {
    const apply = (config: SiteConfig | undefined) => {
      if (!this.active) return;
      const sampled = config !== undefined && sampleSession(this.session, config.telemetry_sample_rate, this.random);
      if (sampled) this.batcher.setGate("on");
      else this.deactivate();
      this.resolveConfig(config);
    };
    if (this.options.config) {
      apply(this.options.config);
      return;
    }
    const url = `${this.endpoint}/v1/config?site=${encodeURIComponent(this.options.site)}&sid=${encodeURIComponent(this.session.sid)}`;
    this.cancelConfig = onIdle(this.win, () => {
      this.cancelConfig = noop;
      void fetchConfig(url, this.fetchImpl, this.limits.configTimeoutMs).then(apply);
    });
  }

  /** Not sampled (or config unavailable): drop everything and detach listeners. */
  private deactivate(): void {
    this.cancelSettle();
    for (const c of this.collectors) c.stop();
    this.active = false;
    this.batcher.setGate("off");
  }

  private changeRoute(pathname: string, navType: NavType, force = false): void {
    if (!force && pathname === this.pathname) return;
    const from = this.route;
    const to = this.matcher.match(pathname);
    for (const c of this.collectors) c.beforeRouteChange?.();
    this.ctx.groups.reset();
    this.nav.begin(from, pathname, to, navType);

    this.pathname = pathname;
    this.route = to;
    this.cancelSettle();
    if (to === undefined) return;

    const prev = navType === "initial" ? (this.session.lastRoute ?? null) : (from ?? null);
    this.session.lastRoute = to;
    const pageview = this.buildEvent("pageview", { prev_route: prev, nav_type: navType, path: pathname });
    if (pageview) this.emit(pageview);
    for (const c of this.collectors) c.onPageview?.();
    this.scheduleSettle();
  }

  /** When the page is ready: wait two frames for layout, then an idle slot. */
  private scheduleSettle(): void {
    let cancelled = false;
    let inner: Cancel = noop;
    const outer = this.nav.whenReady(() => {
      if (cancelled) return;
      inner = afterFrames(this.win, 2, () => {
        inner = onIdle(this.win, () => {
          if (cancelled) return;
          for (const c of this.collectors) c.onSettled?.();
        });
      });
    });
    this.cancelSettle = () => {
      cancelled = true;
      outer();
      inner();
    };
  }

  private onHide(reason: HideReason): void {
    if (!this.active) return;
    for (const c of this.collectors) c.onHide?.(reason);
    this.ctx.pending.settleAll();
    this.session.persist();
    this.batcher.flush("beacon");
  }

  private onShow(restored: boolean): void {
    if (!this.active) return;
    if (restored && this.pathname !== undefined) this.changeRoute(this.pathname, "pop", true);
  }

  private buildEvent<T extends EventType>(
    type: T,
    payload: EventPayload<T>,
    at?: number,
  ): Extract<TelemetryEvent, { type: T }> | undefined {
    if (!this.active || this.route === undefined) return undefined;
    return {
      seq: this.session.nextSeq(),
      t: this.session.t(at),
      type,
      route: this.route,
      ...payload,
    } as unknown as Extract<TelemetryEvent, { type: T }>;
  }

  private emit(event: TelemetryEvent): void {
    if (!this.active) return;
    this.options.onEvent?.(event);
    this.batcher.enqueue(event);
  }

  private resolveLink(target: EventTarget | null): ResolvedLink | undefined {
    const node = target as Node | null;
    const el = node && node.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
    const anchor = el?.closest("a[href], area[href]");
    if (!anchor || anchor.hasAttribute("download")) return undefined;
    const href = anchor.getAttribute("href");
    if (!href || href.startsWith("#")) return undefined;
    const pathname = this.matcher.resolve(href, this.ctx.doc.baseURI);
    if (pathname === undefined) return undefined;
    const route = this.matcher.match(pathname);
    return route === undefined ? undefined : { anchor, pathname, route };
  }
}

/** Sessions kept out of the data: bots and monitors, and users who opted out. */
function excluded(navigator: Navigator | undefined, allowAutomation: boolean): boolean {
  const nav = navigator as (Navigator & { globalPrivacyControl?: boolean }) | undefined;
  return nav?.globalPrivacyControl === true || (!allowAutomation && nav?.webdriver === true);
}

function sessionStorageOf(win: Window): Storage | undefined {
  try {
    return win.sessionStorage;
  } catch {
    return undefined;
  }
}
