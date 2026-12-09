import type { PageView } from "./pageviews";

/**
 * The pages of a recorded site and the ways out of each, for an app that
 * mirrors it (the demo's shop mirrors the GA4 Google Merchandise Store), so a
 * replayed session can click the link or button its user did.
 *
 * Pathnames are listed once, most viewed first, and exits refer to them by
 * index to keep the file small.
 */
export interface SiteCatalog {
  paths: string[];
  /** Page views of each pathname, in `paths` order. */
  views: number[];
  /**
   * By source pathname, its most taken exits: `[index into paths, kind]`,
   * where kind 1 is a button (most often left without a link) and 0 a link.
   * Exits only ever taken through a form are left out; the app's forms make them.
   */
  exits: Record<string, [number, 0 | 1][]>;
}

export interface CatalogOptions {
  /** Most exits kept per page, most taken first. Default 48. */
  maxExits?: number;
}

interface ExitTally {
  click: number;
  programmatic: number;
  other: number;
}

export function buildCatalog(pageviews: Iterable<PageView>, options: CatalogOptions = {}): SiteCatalog {
  const maxExits = options.maxExits ?? 48;
  const views = new Map<string, number>();
  const exits = new Map<string, Map<string, ExitTally>>();
  for (const pv of pageviews) {
    if (pv.path === undefined) continue;
    views.set(pv.path, (views.get(pv.path) ?? 0) + 1);
    if (pv.next_path === undefined || pv.next_path === pv.path) continue;
    let byPath = exits.get(pv.path);
    if (!byPath) exits.set(pv.path, (byPath = new Map()));
    let tally = byPath.get(pv.next_path);
    if (!tally) byPath.set(pv.next_path, (tally = { click: 0, programmatic: 0, other: 0 }));
    if (pv.trigger === "click") tally.click++;
    else if (pv.trigger === "programmatic") tally.programmatic++;
    else tally.other++;
  }
  for (const byPath of exits.values()) for (const path of byPath.keys()) if (!views.has(path)) views.set(path, 0);

  const paths = [...views.keys()].sort((a, b) => views.get(b)! - views.get(a)! || (a < b ? -1 : 1));
  const index = new Map(paths.map((p, i) => [p, i]));
  const out: SiteCatalog["exits"] = {};
  for (const path of [...exits.keys()].sort()) {
    const kept = [...exits.get(path)!]
      .filter(([, t]) => t.click + t.programmatic > 0)
      .sort(([pa, a], [pb, b]) => total(b) - total(a) || (pa < pb ? -1 : 1))
      .slice(0, maxExits)
      .map(([p, t]): [number, 0 | 1] => [index.get(p)!, t.programmatic > t.click ? 1 : 0]);
    if (kept.length) out[path] = kept;
  }
  return { paths, views: paths.map((p) => views.get(p)!), exits: out };
}

const total = (t: ExitTally) => t.click + t.programmatic + t.other;
