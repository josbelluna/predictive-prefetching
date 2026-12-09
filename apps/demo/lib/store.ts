"use client";

import type { MapperRule, NavigationEvent, PackedBatch, PrefetchReport, PrefetchVia, Route, SendMode, TelemetryEvent } from "pp-sdk";

export interface PrefetchEntry {
  href: string;
  pathname: string;
  target: Route;
  rule: MapperRule;
  via: PrefetchVia | undefined;
  p: number;
  /** The page view the prefetch happened on. */
  pageSeq: number;
  used: boolean;
}

/** Everything the panel shows that the SDK reports through callbacks, for this visit. */
export interface DemoState {
  counts: Record<string, number>;
  recent: TelemetryEvent[];
  batches: { count: number; bytes: number; beacons: number };
  /** The navigation that brought the user to the current page, as telemetry measured it. */
  lastNavigation: NavigationEvent | undefined;
  /** Forms started on the current page, by ID. */
  startedForms: Set<string>;
  /** Pathnames prefetched this visit (the router cache, as far as the demo knows). */
  prefetched: Set<string>;
  /** Every prefetch this visit, newest first, with the rule that caused it. */
  prefetchLog: PrefetchEntry[];
  /** Increases on every page view, so a prefetch can be tied to the page it happened on. */
  pageSeq: number;
  pageStartedAt: number;
}

export const state: DemoState = {
  counts: {},
  recent: [],
  batches: { count: 0, bytes: 0, beacons: 0 },
  lastNavigation: undefined,
  startedForms: new Set(),
  prefetched: new Set(),
  prefetchLog: [],
  pageSeq: 0,
  pageStartedAt: 0,
};

let version = 0;
const listeners = new Set<() => void>();

export function changed(): void {
  version++;
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getVersion = () => version;

export function onEvent(event: TelemetryEvent): void {
  state.counts[event.type] = (state.counts[event.type] ?? 0) + 1;
  if (event.type === "navigation") state.lastNavigation = event;
  if (event.type === "form") state.startedForms.add(event.form);
  state.recent.unshift(event);
  state.recent.length = Math.min(state.recent.length, 12);
  changed();
}

export function onBatch(batch: PackedBatch, mode: SendMode): void {
  state.batches.count++;
  state.batches.bytes += batch.bytes;
  if (mode === "beacon") state.batches.beacons++;
  changed();
}

export function onPrefetch(report: PrefetchReport, cause: { rule: MapperRule; target: Route }): void {
  const pathname = new URL(report.href, location.href).pathname;
  state.prefetched.add(pathname);
  state.prefetchLog.unshift({
    href: report.href,
    pathname,
    target: cause.target,
    rule: cause.rule,
    via: report.via,
    p: report.p,
    pageSeq: state.pageSeq,
    used: false,
  });
  changed();
}

/** A new page rendered at `pathname`. */
export function onPageView(pathname: string): void {
  for (const entry of state.prefetchLog) if (entry.pathname === pathname) entry.used = true;
  state.pageSeq++;
  state.pageStartedAt = performance.now();
  state.startedForms = new Set();
  changed();
}

export const SITE = "demo";

const METHOD_KEY = "pp-demo-mapper";

/** The predictor picked in the panel; `null` uses the server's `PP_MAPPER`. */
export function chosenMethod(): "counter" | "graph" | null {
  if (typeof localStorage === "undefined") return null;
  const value = localStorage.getItem(METHOD_KEY);
  return value === "counter" || value === "graph" ? value : null;
}

export function chooseMethod(method: "counter" | "graph"): void {
  localStorage.setItem(METHOD_KEY, method);
  location.reload();
}
