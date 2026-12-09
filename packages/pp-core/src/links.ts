import type { MapperLinks, Route } from "pp-sdk";
import type { PageView } from "./pageviews";

export interface LinkOptions {
  /**
   * Distinct sessions that must have chosen a pathname from a page before it
   * enters the mapper, which every visitor downloads, so one user's own URLs
   * (an order, a quote) never do. Default 3.
   */
  minSessions?: number;
  /** Most pathnames kept per page and target template. Default 3. */
  maxPaths?: number;
}

export const DEFAULT_LINK_OPTIONS: Required<LinkOptions> = { minSessions: 3, maxPaths: 3 };

/** Sessions remembered per pathname; enough for any sensible `minSessions`. */
const MAX_TRACKED_SESSIONS = 100;

interface Tally {
  views: number;
  sessions: Set<string>;
}

/** Counts, per page pathname and next template, which next pathnames visitors chose (the mapper's `links`). */
export class LinkCounter {
  /** Set by `add`; whoever rebuilds the mapper clears it. */
  dirty = false;
  private readonly counts = new Map<string, Map<Route, Map<string, Tally>>>();

  add(pv: PageView): void {
    if (pv.path === undefined || pv.next_route === null || pv.next_path === undefined || pv.next_path === pv.path) return;
    let byTarget = this.counts.get(pv.path);
    if (!byTarget) this.counts.set(pv.path, (byTarget = new Map()));
    let byPath = byTarget.get(pv.next_route);
    if (!byPath) byTarget.set(pv.next_route, (byPath = new Map()));
    let tally = byPath.get(pv.next_path);
    if (!tally) byPath.set(pv.next_path, (tally = { views: 0, sessions: new Set() }));
    tally.views++;
    if (tally.sessions.size < MAX_TRACKED_SESSIONS) tally.sessions.add(pv.sid);
    this.dirty = true;
  }

  /** Pathnames chosen by at least `minSessions` sessions, most viewed first; keys sorted so equal tables serialize equally. */
  table(options: LinkOptions = {}): MapperLinks {
    const { minSessions, maxPaths } = { ...DEFAULT_LINK_OPTIONS, ...options };
    const out: MapperLinks = {};
    for (const path of [...this.counts.keys()].sort()) {
      const byTarget = this.counts.get(path)!;
      const targets: Record<Route, string[]> = {};
      for (const target of [...byTarget.keys()].sort()) {
        const ranked = [...byTarget.get(target)!]
          .filter(([, t]) => t.sessions.size >= minSessions)
          .sort(([pa, a], [pb, b]) => b.views - a.views || (pa < pb ? -1 : pa > pb ? 1 : 0))
          .slice(0, maxPaths)
          .map(([p]) => p);
        if (ranked.length) targets[target] = ranked;
      }
      if (Object.keys(targets).length) out[path] = targets;
    }
    return out;
  }
}
