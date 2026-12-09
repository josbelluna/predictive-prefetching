import {
  AREA_MIN_MS,
  HOVER_MIN_MS,
  conditionKind,
  isIntentKind,
  isMapper,
  type Mapper,
  type MapperRule,
} from "../mapper";
import type { PrefetchReport } from "../telemetry/collectors/prefetch";
import { formId, formOf } from "../telemetry/forms";
import { LinkGroups } from "../telemetry/groups";
import { compileManifest, fillTemplate, normalizePathname, templateParams, type RouteManifest, type RouteMatcher } from "../telemetry/manifest";
import { intersectsViewport, scrollDepthPct } from "../telemetry/quantize";
import type { Mode, PrefetchVia, Route, SiteConfig } from "../telemetry/schema";
import type { Telemetry } from "../telemetry/telemetry";
import { afterFrames, onIdle, throttle, type Cancel } from "../util/idle";
import { matchingRules, RouteHistory } from "./history";

export interface ExecutorOptions {
  manifest: RouteManifest;
  /** Issues the prefetch, for example `(href) => router.prefetch(href)`. */
  prefetch: (href: string) => void;
  /** Supplies the site config and receives a report for every prefetch. */
  telemetry?: Pick<Telemetry, "config" | "reportPrefetch">;
  /** Use this config instead of the telemetry's. */
  config?: SiteConfig | Promise<SiteConfig | undefined>;
  /** Stripped from pathnames before matching, as in Next.js `basePath`. */
  basePath?: string;
  /** Most prefetches per page view from land, scroll, and dwell rules. Default 3. */
  maxPerPage?: number;
  /** Most prefetches per page view from hover, area, and form rules. Default 3. */
  maxIntentPerPage?: number;
  /**
   * The site's own URL (as a link's `href` would be) for a predicted template, tried after links, static
   * templates, route parameters, and recent pages. For example, a multi-step
   * form can return its next step once the fields that decide it are filled.
   */
  resolve?: (template: Route, context: ResolveContext) => string | undefined;
  /** Called for every prefetch, after `prefetch`, with the rule and target behind it (debugging, demos). */
  onPrefetch?: (report: PrefetchReport, cause: { rule: MapperRule; target: Route }) => void;
  window?: Window;
  fetch?: typeof fetch;
}

/** What the `resolve` hook knows when a rule fires. */
export interface ResolveContext {
  route: Route;
  pathname: string;
  /** The current pathname's dynamic segments, still URL-encoded. */
  params: Readonly<Record<string, string>>;
  /** The form whose first focus or input fired the rule, for a form rule. */
  form?: { id: string; element: HTMLFormElement };
}

/** What the executor knows about the current page (debugging, demos). */
export interface ExecutorPage {
  route: Route | undefined;
  /** Templates of the session's previous page views, most recent last. */
  history: Route[];
  /** The rules that apply here: per condition, the one with the longest matching history. */
  rules: MapperRule[];
}

export interface Executor {
  /** The mode in effect: `off` until the config arrives, or when the network is constrained. */
  readonly mode: Mode;
  /** The loaded mapper, in `mapper` mode. */
  readonly mapper: Mapper | undefined;
  /** The current page, once a route is known. */
  readonly page: ExecutorPage | undefined;
  start(): void;
  /** Tell the executor the active route changed. `pathname` may be a path or URL. */
  notifyRouteChange(pathname: string): void;
  stop(): void;
}

const SCROLL_CHECK_MS = 250;
const noop: Cancel = () => {};

/** Prefetch executor. */
export function createExecutor(options: ExecutorOptions): Executor {
  let runtime: ExecutorRuntime | undefined;
  return {
    get mode() {
      return runtime?.mode ?? "off";
    },
    get mapper() {
      return runtime?.mapper;
    },
    get page() {
      return runtime?.currentPage();
    },
    start() {
      if (runtime) return;
      const win = options.window ?? (typeof window === "undefined" ? undefined : window);
      if (!win) return;
      runtime = new ExecutorRuntime(options, win);
      runtime.start();
    },
    notifyRouteChange(pathname) {
      runtime?.notifyRouteChange(pathname);
    },
    stop() {
      runtime?.stop();
      runtime = undefined;
    },
  };
}

/** Where the pointer rests, and the timer that fires its rule. */
interface Rest {
  target: Element;
  timer: ReturnType<typeof setTimeout> | undefined;
}

interface Page {
  pathname: string;
  route: Route | undefined;
  /** Templates of the session's previous page views, most recent last. */
  history: Route[];
  startedAt: number;
  settled: boolean;
  /** Prefetches issued on this page by land, scroll, and dwell rules. */
  count: number;
  /** Prefetches issued on this page by hover, area, and form rules. */
  intentCount: number;
  /** Targets already handled on this page. */
  done: Set<Route>;
  /** Forms whose rule already fired on this page. */
  forms: Set<string>;
  /** The pathname's dynamic segments, for the `params` URL source. */
  params: Record<string, string>;
  timers: ReturnType<typeof setTimeout>[];
  hover: Rest | undefined;
  area: Rest | undefined;
  cancelSettle: Cancel;
}

interface Candidate {
  href: string;
  pathname: string;
}

interface Resolved extends Candidate {
  via: PrefetchVia;
}

type FormContext = NonNullable<ResolveContext["form"]>;

class ExecutorRuntime {
  mode: Mode = "off";
  mapper: Mapper | undefined;
  private readonly matcher: RouteMatcher;
  private readonly doc: Document;
  private readonly groups: LinkGroups;
  private readonly history: RouteHistory;
  private readonly maxPerPage: number;
  private readonly maxIntentPerPage: number;
  private readonly prefetched = new Set<string>();
  /** The last pathname seen for each template this session, for the `recent` URL source. Memory only. */
  private readonly recent = new Map<Route, string>();
  private readonly scrollCheck;
  private page: Page | undefined;
  private active = true;
  private cancelMapper: Cancel = noop;

  constructor(
    private readonly options: ExecutorOptions,
    private readonly win: Window,
  ) {
    this.matcher = compileManifest(options.manifest, options.basePath ? { basePath: options.basePath } : {});
    this.doc = win.document;
    this.groups = new LinkGroups(this.doc, this.matcher);
    this.history = new RouteHistory(sessionStorageOf(win));
    this.maxPerPage = options.maxPerPage ?? 3;
    this.maxIntentPerPage = options.maxIntentPerPage ?? 3;
    this.scrollCheck = throttle(() => this.decide(), SCROLL_CHECK_MS, () => win.performance.now());
  }

  start(): void {
    this.win.addEventListener("scroll", this.onScroll, { passive: true });
    this.doc.addEventListener("pointerover", this.onPointerOver, { passive: true });
    this.doc.addEventListener("pointerout", this.onPointerOut, { passive: true });
    this.doc.addEventListener("focusin", this.onFormInteract, { capture: true, passive: true });
    this.doc.addEventListener("input", this.onFormInteract, { capture: true, passive: true });
    this.notifyRouteChange(this.win.location.href);
    const config = this.options.config ?? this.options.telemetry?.config;
    if (config) void Promise.resolve(config).then((c) => this.applyConfig(c));
  }

  stop(): void {
    this.active = false;
    this.win.removeEventListener("scroll", this.onScroll);
    this.doc.removeEventListener("pointerover", this.onPointerOver);
    this.doc.removeEventListener("pointerout", this.onPointerOut);
    this.doc.removeEventListener("focusin", this.onFormInteract, { capture: true });
    this.doc.removeEventListener("input", this.onFormInteract, { capture: true });
    this.scrollCheck.cancel();
    this.cancelMapper();
    this.leavePage();
  }

  notifyRouteChange(href: string): void {
    if (!this.active) return;
    const pathname = this.matcher.resolve(href, this.win.location.href);
    if (pathname === undefined || pathname === this.page?.pathname) return;
    this.leavePage();
    this.groups.reset();
    const route = this.matcher.match(pathname);
    if (route !== undefined) this.recent.set(route, pathname);
    const page: Page = {
      pathname,
      route,
      history: this.history.enter(pathname, route),
      startedAt: this.win.performance.now(),
      settled: false,
      count: 0,
      intentCount: 0,
      done: new Set(),
      forms: new Set(),
      params: (route !== undefined && templateParams(route, pathname)) || {},
      timers: [],
      hover: undefined,
      area: undefined,
      cancelSettle: noop,
    };
    this.page = page;
    let cancelIdle: Cancel = noop;
    const cancelFrames = afterFrames(this.win, 2, () => {
      cancelIdle = onIdle(this.win, () => {
        page.settled = true;
        this.decide();
      });
    });
    page.cancelSettle = () => {
      cancelFrames();
      cancelIdle();
    };
    this.scheduleDwellRules();
  }

  private leavePage(): void {
    const page = this.page;
    if (!page) return;
    page.cancelSettle();
    for (const timer of page.timers) clearTimeout(timer);
    clearTimeout(page.hover?.timer);
    clearTimeout(page.area?.timer);
    this.page = undefined;
  }

  private applyConfig(config: SiteConfig | undefined): void {
    if (!this.active || !config) return;
    this.mode = constrainedNetwork(this.win.navigator) ? "off" : config.mode;
    if (this.mode === "mapper" && config.mapper_url) this.loadMapper(config.mapper_url);
  }

  private loadMapper(url: string): void {
    const fetchImpl = this.options.fetch ?? this.win.fetch?.bind(this.win);
    if (!fetchImpl) return;
    this.cancelMapper = onIdle(this.win, () => {
      this.cancelMapper = noop;
      void fetchImpl(url, { credentials: "same-origin" })
        .then((res) => (res.ok ? res.json() : undefined))
        .then((body: unknown) => {
          if (!this.active || !isMapper(body)) return;
          this.mapper = body;
          this.scheduleDwellRules();
          this.decide();
        })
        .catch(() => {});
    });
  }

  currentPage(): ExecutorPage | undefined {
    const page = this.page;
    return page && { route: page.route, history: page.history, rules: this.rulesForPage() };
  }

  /** The current page's rules, one per condition: the one with the longest history matching the session's. */
  private rulesForPage(): MapperRule[] {
    const page = this.page;
    if (this.mode !== "mapper" || !this.mapper || page?.route === undefined) return [];
    return matchingRules(this.mapper.routes[page.route] ?? [], page.history);
  }

  private scheduleDwellRules(): void {
    const page = this.page;
    if (!page) return;
    for (const timer of page.timers) clearTimeout(timer);
    page.timers = [];
    const elapsed = this.win.performance.now() - page.startedAt;
    for (const rule of this.rulesForPage()) {
      if (rule.when === "land" || !("dwell_ms" in rule.when)) continue;
      const wait = rule.when.dwell_ms - elapsed;
      if (wait > 0) page.timers.push(setTimeout(() => this.decide(), wait));
    }
  }

  /** A decision point: apply every land, scroll, and dwell rule whose condition holds. */
  private decide(): void {
    const page = this.page;
    if (!this.active || !page?.settled) return;
    const rules = this.rulesForPage();
    if (rules.length === 0) return;
    const depth = scrollDepthPct(this.win.scrollY, this.win.innerHeight, this.doc.documentElement.scrollHeight);
    const elapsed = this.win.performance.now() - page.startedAt;
    for (const rule of rules) {
      const kind = conditionKind(rule.when);
      if (isIntentKind(kind)) continue;
      if (kind === "scroll" && depth < (rule.when as { scroll: number }).scroll) continue;
      if (kind === "dwell" && elapsed < (rule.when as { dwell_ms: number }).dwell_ms) continue;
      this.apply(page, rule);
    }
  }

  /**
   * Prefetch a rule's targets within its budget. A target with no URL stays
   * pending until the next decision point.
   */
  private apply(page: Page, rule: MapperRule, preferred?: Element, form?: FormContext): void {
    const kind = conditionKind(rule.when);
    const intent = isIntentKind(kind);
    for (const target of rule.prefetch) {
      if ((intent ? page.intentCount : page.count) >= (intent ? this.maxIntentPerPage : this.maxPerPage)) return;
      if (page.done.has(target.route)) continue;
      const url = this.resolveTarget(page, target.route, preferred, form);
      if (!url) continue;
      page.done.add(target.route);
      if (url === "covered") continue;
      if (intent) page.intentCount++;
      else page.count++;
      this.issue({ href: url.href, source: this.mapper!.method, rule: kind, via: url.via, p: target.p }, url.pathname, { rule, target: target.route });
    }
  }

  /** The current page's rule for this hovered template, group, or form, if the mapper has one. */
  private intentRule(key: { hover: Route } | { area: string } | { form: string }): MapperRule | undefined {
    const [kind, value] = Object.entries(key)[0] as ["hover" | "area" | "form", string];
    return this.rulesForPage().find((r) => r.when !== "land" && (r.when as Record<string, unknown>)[kind] === value);
  }

  /** The first focus or input in a form fires its rule, once per form per page. */
  private readonly onFormInteract = (e: Event): void => {
    const page = this.page;
    if (!this.active || !page) return;
    const element = formOf(e.target);
    const id = element && formId(element, this.matcher, this.doc.baseURI);
    if (id === undefined || page.forms.has(id)) return;
    const rule = this.intentRule({ form: id });
    if (!rule) return;
    page.forms.add(id);
    this.apply(page, rule, undefined, { id, element: element! });
  };

  /**
   * A URL for `target`, from the first source that has one: the hovered link,
   * the pathname visitors most often chose from this page, a link on the page,
   * the template itself when it has no dynamic segments, the current route's
   * parameters, a page visited earlier this session, then the app's `resolve`
   * hook. `covered` when that URL was already prefetched.
   */
  private resolveTarget(page: Page, target: Route, preferred?: Element, form?: FormContext): Resolved | "covered" | undefined {
    const own = preferred && this.candidate(preferred);
    if (own && this.matcher.match(own.pathname) === target) return this.prefetched.has(own.pathname) ? "covered" : { ...own, via: "link" };
    const learned = this.fromLinks(page, target);
    if (learned) return learned;
    const link = this.findLink(target);
    if (link) return link === "covered" ? link : { ...link, via: "link" };
    const sources: [PrefetchVia, () => string | undefined][] = [
      ["static", () => fillTemplate(target, {})],
      ["params", () => fillTemplate(target, page.params)],
      ["recent", () => this.recent.get(target)],
      ["app", () => this.fromApp(page, target, form)],
    ];
    for (const [via, source] of sources) {
      const url = source();
      if (url === undefined) continue;
      const pathname = via === "app" ? this.matcher.resolve(url, this.doc.baseURI) : normalizePathname(url);
      if (pathname === undefined || pathname === page.pathname || this.matcher.match(pathname) !== target) continue;
      if (this.prefetched.has(pathname)) return "covered";
      const search = via === "app" ? new URL(url, this.doc.baseURI).search : "";
      return { href: pathname + search, pathname, via };
    }
    return undefined;
  }

  private fromApp(page: Page, target: Route, form: FormContext | undefined): string | undefined {
    const resolve = this.options.resolve;
    if (!resolve || page.route === undefined) return undefined;
    try {
      const href = resolve(target, { route: page.route, pathname: page.pathname, params: { ...page.params }, ...(form ? { form } : {}) });
      return typeof href === "string" ? href : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Start or keep a rest on `target`. When the pointer is still there after
   * `wait`, the rule fires; moving elsewhere first cancels it.
   */
  private rest(page: Page, slot: "hover" | "area", target: Element | undefined, rule: () => MapperRule | undefined, wait: number): void {
    const current = page[slot];
    if (current?.target === target) return;
    clearTimeout(current?.timer);
    page[slot] = undefined;
    if (!target) return;
    const r = rule();
    const rest: Rest = { target, timer: undefined };
    if (r) {
      rest.timer = setTimeout(() => {
        if (this.page === page && page[slot] === rest) this.apply(page, r, slot === "hover" ? target : undefined);
      }, wait);
    }
    page[slot] = rest;
  }

  private readonly onPointerOver = (e: PointerEvent): void => {
    const page = this.page;
    if (!this.active || !page || (e.pointerType !== "mouse" && e.pointerType !== "pen")) return;
    const node = e.target as Node | null;
    const el = node && node.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
    const anchor = el?.closest("a[href]") ?? undefined;
    this.rest(page, "hover", anchor, () => {
      const candidate = anchor && this.candidate(anchor);
      const template = candidate && this.matcher.match(candidate.pathname);
      return template === undefined ? undefined : this.intentRule({ hover: template });
    }, HOVER_MIN_MS);
    const group = this.groups.groupOf(e.target);
    this.rest(page, "area", group?.container, () => (group ? this.intentRule({ area: group.id }) : undefined), AREA_MIN_MS);
  };

  /** The pointer left the document. */
  private readonly onPointerOut = (e: PointerEvent): void => {
    const page = this.page;
    if (!page || e.relatedTarget !== null) return;
    this.rest(page, "hover", undefined, () => undefined, 0);
    this.rest(page, "area", undefined, () => undefined, 0);
  };

  /**
   * The first pathname in the mapper's `links` for this page and `target`,
   * through a link to it when the page has one (which keeps the link's query
   * string). `covered` when it was already prefetched.
   */
  private fromLinks(page: Page, target: Route): Resolved | "covered" | undefined {
    for (const path of this.mapper?.links?.[page.pathname]?.[target] ?? []) {
      const pathname = normalizePathname(path);
      if (pathname === page.pathname || this.matcher.match(pathname) !== target) continue;
      if (this.prefetched.has(pathname)) return "covered";
      for (const anchor of this.doc.querySelectorAll("a[href]")) {
        const candidate = this.candidate(anchor);
        if (candidate?.pathname === pathname) return { ...candidate, via: "link" };
      }
      return { href: pathname, pathname, via: "learned" };
    }
    return undefined;
  }

  /**
   * A link on the page for `target`: one in the viewport, else the first in
   * document order. `covered` when a link for it was already prefetched
   * earlier in the session, so the rule needs nothing more.
   */
  private findLink(target: Route): Candidate | "covered" | undefined {
    let visible: Candidate | undefined;
    let fallback: Candidate | undefined;
    for (const anchor of this.doc.querySelectorAll("a[href]")) {
      const candidate = this.candidate(anchor);
      if (!candidate || this.matcher.match(candidate.pathname) !== target) continue;
      if (this.prefetched.has(candidate.pathname)) return "covered";
      if (!visible && intersectsViewport(anchor.getBoundingClientRect(), this.win.innerWidth, this.win.innerHeight)) visible = candidate;
      fallback ??= candidate;
    }
    return visible ?? fallback;
  }

  /** An internal link to somewhere other than the current page. */
  private candidate(anchor: Element): Candidate | undefined {
    const raw = anchor.getAttribute("href");
    if (!raw || raw.startsWith("#") || anchor.hasAttribute("download")) return undefined;
    const pathname = this.matcher.resolve(raw, this.doc.baseURI);
    if (pathname === undefined || pathname === this.page?.pathname) return undefined;
    const search = new URL(raw, this.doc.baseURI).search;
    return { href: pathname + search, pathname };
  }

  private issue(report: PrefetchReport, pathname: string, cause: { rule: MapperRule; target: Route }): void {
    this.prefetched.add(pathname);
    this.options.prefetch(report.href);
    this.options.telemetry?.reportPrefetch(report);
    this.options.onPrefetch?.(report, cause);
  }

  private readonly onScroll = (): void => {
    if (this.mode === "mapper") this.scrollCheck.call();
  };
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

function sessionStorageOf(win: Window): Storage | undefined {
  try {
    return win.sessionStorage;
  } catch {
    return undefined;
  }
}

function constrainedNetwork(navigator: Navigator | undefined): boolean {
  const connection = (navigator as (Navigator & { connection?: NetworkInformationLike }) | undefined)?.connection;
  return connection?.saveData === true || connection?.effectiveType === "2g" || connection?.effectiveType === "slow-2g";
}