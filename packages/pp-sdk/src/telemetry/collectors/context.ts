import type { LinkGroups } from "../groups";
import type { TelemetryLimits } from "../limits";
import type { RouteMatcher } from "../manifest";
import type { PendingEvents } from "../pending";
import type { EventPayload, EventType, Route, TelemetryEvent } from "../schema";

export interface ResolvedLink {
  anchor: Element;
  /** Normalized pathname: no origin, query string, or fragment. */
  pathname: string;
  route: Route;
}

export type HideReason = "pagehide" | "hidden";

/** What collectors share with the orchestrator. */
export interface CollectorContext {
  readonly win: Window;
  readonly doc: Document;
  readonly limits: TelemetryLimits;
  readonly matcher: RouteMatcher;
  readonly pending: PendingEvents;
  /** Link groups of the current page; reset on every route change. */
  readonly groups: LinkGroups;
  /** Normalized pathnames handed to `reportPrefetch` this session. */
  readonly prefetched: Set<string>;
  /** Monotonic ms (`performance.now()`). */
  now(): number;
  route(): Route | undefined;
  pathname(): string | undefined;
  /**
   * Build an event for the current route, assigning `seq` now and `t` from
   * `at` (a `performance.now()` timestamp, default now). Returns `undefined`
   * when the current route is not in the manifest or telemetry is inactive.
   */
  event<T extends EventType>(type: T, payload: EventPayload<T>, at?: number): Extract<TelemetryEvent, { type: T }> | undefined;
  emit(event: TelemetryEvent): void;
  /** Internal, manifest-matched link that contains `target`, if any. */
  resolveLink(target: EventTarget | null): ResolvedLink | undefined;
  /** Normalized pathname and route for an href; `route` is undefined when the manifest has no match. */
  resolveHref(href: string): { pathname: string; route: Route | undefined } | undefined;
}

export interface Collector {
  start(): void;
  stop(): void;
  /** The active route is about to change: close per-page state. */
  beforeRouteChange?(): void;
  /** A `pageview` was just emitted. */
  onPageview?(): void;
  /** The page's content is ready and layout has settled. */
  onSettled?(): void;
  /** The tab was hidden or the page is unloading. */
  onHide?(reason: HideReason): void;
}
