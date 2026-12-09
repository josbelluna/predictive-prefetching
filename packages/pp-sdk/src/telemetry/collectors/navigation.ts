import type { Cancel } from "../../util/idle";
import { formAction } from "../forms";
import type { Pending } from "../pending";
import type { NavigationEvent, NavTrigger, NavType, Route } from "../schema";
import type { Collector, CollectorContext, HideReason } from "./context";

interface Intent {
  trigger: NavTrigger;
  at: number;
  /** Where a link points, or where a form's `action` points; a form may also land elsewhere. */
  pathname: string | undefined;
  route: Route | undefined;
  /** The route a link or a form's explicit `action` asked for, to recognize a redirect. */
  requested?: Route;
  /** From the Navigation API: whether the browser is loading a new document. */
  hard?: boolean;
}

/** The parts of the Navigation API's `NavigateEvent` used here. */
interface NavigateEventLike extends Event {
  navigationType: "push" | "replace" | "reload" | "traverse";
  destination: { url: string; sameDocument: boolean };
  hashChange: boolean;
  formData: FormData | null;
  downloadRequest: string | null;
}

interface MarkerState {
  el: Element | null;
  value: string | null;
  changedAt: number;
}

const KEY_TO_CLICK_MS = 500;
const noop: Cancel = () => {};

/**
 * Emits `navigation` events and tracks the ready marker.
 *
 * Latency is measured from navigation start (the link click, the `popstate`,
 * or the route change itself) to the first change of the `[data-pp-ready]`
 * element after that start. Because a marker change is recorded whenever it
 * happens, the measurement works whether the framework renders the new page
 * before or after it calls `notifyRouteChange`.
 */
export class NavigationTracker implements Collector {
  private intent: Intent | undefined;
  private lastKey: { at: number; anchor: Element } | undefined;
  private popAt: number | undefined;
  private marker: MarkerState = { el: null, value: null, changedAt: -Infinity };
  private markerSeen = false;
  private ready = false;
  private waiting: { pending: Pending<NavigationEvent>; t0: number } | undefined;
  private readonly waiters = new Set<() => void>();
  private observer: MutationObserver | undefined;

  constructor(
    private readonly ctx: CollectorContext,
    private readonly readyAttribute: string,
  ) {}

  start(): void {
    const { doc, win } = this.ctx;
    doc.addEventListener("keydown", this.onKeyDown, { capture: true, passive: true });
    doc.addEventListener("click", this.onClick, { capture: true, passive: true });
    doc.addEventListener("submit", this.onSubmit, { capture: true, passive: true });
    win.addEventListener("popstate", this.onPopState);
    navigationOf(win)?.addEventListener("navigate", this.onNavigate);
    if (typeof MutationObserver === "function") {
      this.observer = new MutationObserver(this.checkMarker);
      this.observer.observe(doc.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: [this.readyAttribute],
      });
    }
    this.checkMarker();
  }

  stop(): void {
    const { doc, win } = this.ctx;
    doc.removeEventListener("keydown", this.onKeyDown, { capture: true });
    doc.removeEventListener("click", this.onClick, { capture: true });
    doc.removeEventListener("submit", this.onSubmit, { capture: true });
    win.removeEventListener("popstate", this.onPopState);
    navigationOf(win)?.removeEventListener("navigate", this.onNavigate);
    this.observer?.disconnect();
    this.observer = undefined;
    this.finishWaiting();
    for (const run of [...this.waiters]) run();
  }

  /**
   * Called before the orchestrator switches routes. Emits a `navigation` event
   * for the route being left (when both routes are in the manifest).
   */
  begin(from: Route | undefined, toPathname: string, toRoute: Route | undefined, navType: NavType): void {
    this.finishWaiting();
    this.checkMarker();
    const { ctx } = this;
    const now = ctx.now();

    if (navType === "initial") {
      this.intent = undefined;
      this.ready = this.marker.el !== null;
      return;
    }

    let trigger: NavTrigger;
    let t0: number;
    let requested: Route | undefined;
    const intent = this.intent;
    const fresh = (at: number | undefined) => at !== undefined && now - at <= ctx.limits.clickIntentMs;
    if (intent && fresh(intent.at) && this.leadsTo(intent, toPathname, navType, now)) {
      trigger = intent.trigger;
      t0 = intent.at;
      if (intent.requested !== undefined && intent.pathname !== toPathname && intent.requested !== toRoute) requested = intent.requested;
    } else if (navType === "pop") {
      trigger = "back";
      t0 = fresh(this.popAt) ? this.popAt! : now;
    } else {
      trigger = "programmatic";
      t0 = now;
    }
    this.intent = undefined;
    this.popAt = undefined;
    this.ready = this.marker.el !== null && this.marker.changedAt >= t0;

    if (from === undefined || toRoute === undefined) return;
    const event = ctx.event(
      "navigation",
      {
        to_route: toRoute,
        ...(requested !== undefined ? { requested_route: requested } : {}),
        trigger,
        hard: false,
        was_prefetched: ctx.prefetched.has(toPathname),
        latency_ms: null,
      },
      t0,
    );
    if (!event) return;
    const pending = ctx.pending.hold(event, ctx.limits.navigationTimeoutMs);
    if (this.ready) {
      event.latency_ms = Math.max(0, Math.round(this.marker.changedAt - t0));
      pending.resolve();
    } else {
      this.waiting = { pending, t0 };
    }
  }

  /**
   * Whether a route change to `toPathname` is the one `intent` started. A
   * submission leads to whatever route change follows it; a link click to its
   * own pathname or, shortly after the click, to a redirect.
   */
  private leadsTo(intent: Intent, toPathname: string, navType: NavType, now: number): boolean {
    if (intent.trigger === "back") return navType === "pop";
    if (navType === "pop") return false;
    if (intent.trigger === "form" || intent.pathname === toPathname) return true;
    return (intent.trigger === "click" || intent.trigger === "key") && now - intent.at <= this.ctx.limits.redirectIntentMs;
  }

  /** Explicit ready signal, for pages that do not render the marker attribute. */
  markReady(): void {
    this.markerSeen = true;
    this.marker = { ...this.marker, changedAt: this.ctx.now() };
    this.onReady(this.marker.changedAt);
  }

  /**
   * Run `cb` once the current page is ready: immediately if it already is or
   * the site never renders a marker, otherwise on the next marker change or
   * after `settleTimeoutMs`.
   */
  whenReady(cb: () => void): Cancel {
    if (this.ready || !this.markerSeen) {
      cb();
      return noop;
    }
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      this.waiters.delete(run);
      cb();
    };
    const timer = setTimeout(run, this.ctx.limits.settleTimeoutMs);
    this.waiters.add(run);
    return () => {
      done = true;
      clearTimeout(timer);
      this.waiters.delete(run);
    };
  }

  onHide(reason: HideReason): void {
    // A recent intent that never became a soft navigation is a full-page one: a link, a native form
    // submission, or (seen through the Navigation API) code setting `location` or a back to another document.
    const intent = this.intent;
    if (reason !== "pagehide" || !intent) return;
    this.intent = undefined;
    const { ctx } = this;
    if (ctx.now() - intent.at > ctx.limits.clickIntentMs || intent.route === undefined || intent.pathname === undefined) return;
    if (intent.hard === false || (intent.trigger !== "form" && intent.pathname === ctx.pathname())) return;
    const event = ctx.event(
      "navigation",
      {
        to_route: intent.route,
        trigger: intent.trigger,
        hard: true,
        was_prefetched: ctx.prefetched.has(intent.pathname),
        latency_ms: null,
      },
      intent.at,
    );
    if (event) ctx.emit(event);
  }

  private finishWaiting(): void {
    this.waiting?.pending.resolve();
    this.waiting = undefined;
  }

  private onReady(at: number): void {
    if (this.waiting) {
      this.waiting.pending.event.latency_ms = Math.max(0, Math.round(at - this.waiting.t0));
      this.finishWaiting();
    }
    this.ready = true;
    for (const run of [...this.waiters]) run();
  }

  private readonly checkMarker = (): void => {
    const attr = this.readyAttribute;
    const el = this.ctx.doc.querySelector(`[${attr}]`);
    const value = el?.getAttribute(attr) ?? null;
    if (el === this.marker.el && value === this.marker.value) return;
    const at = this.ctx.now();
    this.marker = { el, value, changedAt: at };
    if (el) {
      this.markerSeen = true;
      this.onReady(at);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== "Enter") return;
    const link = this.ctx.resolveLink(e.target);
    if (link) this.lastKey = { at: this.ctx.now(), anchor: link.anchor };
  };

  private readonly onClick = (e: MouseEvent): void => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = this.ctx.resolveLink(e.target);
    if (!link) return;
    const target = link.anchor.getAttribute("target");
    if (target && target !== "_self") return;
    const now = this.ctx.now();
    const viaKey = this.lastKey?.anchor === link.anchor && now - this.lastKey.at < KEY_TO_CLICK_MS;
    this.lastKey = undefined;
    this.intent = { trigger: viaKey ? "key" : "click", at: now, pathname: link.pathname, route: link.route, requested: link.route };
  };

  private readonly onSubmit = (e: SubmitEvent): void => {
    const form = e.target as Element | null;
    if (!form || form.nodeType !== 1) return;
    const target = form.getAttribute("target");
    if (target && target !== "_self") return;
    const { ctx } = this;
    const action = formAction(form, ctx.matcher, ctx.doc.baseURI);
    // With no `action`, a native submission reloads the current page.
    const pathname = action?.pathname ?? (form.hasAttribute("action") ? undefined : ctx.pathname());
    this.intent = {
      trigger: "form",
      at: ctx.now(),
      pathname,
      route: action?.route ?? (pathname === undefined ? undefined : ctx.route()),
      ...(action ? { requested: action.route } : {}),
    };
  };

  private readonly onPopState = (): void => {
    this.popAt = this.ctx.now();
  };

  /**
   * The Navigation API reports every navigation the page starts, soft or
   * hard. It tells whether a click or submission loads a new document, and
   * supplies the destination of hard navigations no listener above sees.
   */
  private readonly onNavigate = (e: Event): void => {
    const nav = e as NavigateEventLike;
    if (nav.navigationType === "reload" || nav.hashChange || nav.downloadRequest !== null) return;
    const { ctx } = this;
    const now = ctx.now();
    const hard = !nav.destination.sameDocument;
    const intent = this.intent;
    if (intent && nav.navigationType !== "traverse" && now - intent.at <= ctx.limits.clickIntentMs) {
      intent.hard = hard;
      return;
    }
    // Soft navigations without an intent are worked out from the route change itself.
    if (!hard) return;
    const to = ctx.resolveHref(nav.destination.url);
    const trigger: NavTrigger = nav.navigationType === "traverse" ? "back" : nav.formData ? "form" : "programmatic";
    this.intent = { trigger, at: now, pathname: to?.pathname, route: to?.route, hard };
  };
}

function navigationOf(win: Window): EventTarget | undefined {
  return (win as Window & { navigation?: EventTarget }).navigation;
}
