import type { PrefetchRule, PrefetchSource, PrefetchVia } from "../schema";
import type { Collector, CollectorContext } from "./context";

export interface PrefetchReport {
  /** The concrete href that was prefetched. */
  href: string;
  source: PrefetchSource;
  /** The mapper condition that fired. */
  rule: PrefetchRule;
  /** Where the URL came from. */
  via?: PrefetchVia;
  /** The mapper's probability for the target, in 0..1. */
  p: number;
  /** Transfer size, if the caller already knows it. Otherwise it is read from Resource Timing. */
  bytes?: number;
}

interface Watch {
  pathname: string;
  since: number;
  bytes: number;
  matched: boolean;
}

/** Tolerance for a prefetch request that starts just before it is reported. */
const START_SLACK_MS = 50;

/**
 * `prefetch`: one event per prefetch issued by the executor. When the caller
 * does not pass `bytes`, the transfer sizes of Resource Timing entries for the
 * same pathname are summed over `prefetchBytesWindowMs` (a Next.js prefetch
 * can be several requests).
 */
export class PrefetchCollector implements Collector {
  private readonly watches = new Set<Watch>();
  private observer: PerformanceObserver | undefined;

  constructor(private readonly ctx: CollectorContext) {}

  start(): void {}

  stop(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    this.watches.clear();
  }

  report(report: PrefetchReport): void {
    const { ctx } = this;
    const resolved = ctx.resolveHref(report.href);
    if (!resolved) return;
    ctx.prefetched.add(resolved.pathname);
    if (resolved.route === undefined) return;

    const now = ctx.now();
    const event = ctx.event("prefetch", {
      target_route: resolved.route,
      source: report.source,
      rule: report.rule,
      ...(report.via !== undefined ? { via: report.via } : {}),
      p: roundProbability(report.p),
      ...(report.bytes !== undefined ? { bytes: Math.round(report.bytes) } : {}),
    });
    if (!event) return;
    if (report.bytes !== undefined || !this.ensureObserver()) {
      ctx.emit(event);
      return;
    }
    const watch: Watch = { pathname: resolved.pathname, since: now - START_SLACK_MS, bytes: 0, matched: false };
    this.watches.add(watch);
    ctx.pending.hold(event, ctx.limits.prefetchBytesWindowMs, (e) => {
      if (watch.matched) e.bytes = watch.bytes;
      this.watches.delete(watch);
      if (this.watches.size === 0) this.stop();
    });
  }

  private ensureObserver(): boolean {
    if (this.observer) return true;
    if (typeof PerformanceObserver !== "function") return false;
    try {
      this.observer = new PerformanceObserver((list) => this.onEntries(list.getEntries()));
      this.observer.observe({ type: "resource", buffered: true });
      return true;
    } catch {
      this.observer = undefined;
      return false;
    }
  }

  private onEntries(entries: PerformanceEntryList): void {
    for (const entry of entries) {
      const resource = entry as PerformanceResourceTiming;
      const pathname = this.ctx.matcher.resolve(resource.name, this.ctx.doc.baseURI);
      if (pathname === undefined) continue;
      for (const watch of this.watches) {
        if (watch.pathname !== pathname || resource.startTime < watch.since) continue;
        watch.matched = true;
        watch.bytes += resource.transferSize ?? 0;
      }
    }
  }
}

function roundProbability(p: number): number {
  if (!Number.isFinite(p)) return 0;
  return Math.round(Math.min(Math.max(p, 0), 1) * 100) / 100;
}
