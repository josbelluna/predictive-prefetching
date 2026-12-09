import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assignSplits, type PageView, type StoredEvent } from "pp-core";
import type { NavTrigger, Route } from "pp-sdk";

/** Every stored row for `site` in `dir` (all `*.ndjson` files), as pp-server stores them. */
export function readRows(dir: string, site: string): StoredEvent[] {
  if (!existsSync(dir)) throw new Error(`${dir} does not exist; convert a GA4 export first (pnpm --filter pp-server mapper ga4)`);
  const rows: StoredEvent[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".ndjson")).sort()) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as StoredEvent;
      if (row.site === site) rows.push(row);
    }
  }
  return rows;
}

export interface BenchSession {
  sid: string;
  /** In order; the last one is where the session ended, or where it was cut at `maxPages`. */
  pages: PageView[];
}

/** The train page views, and the test sessions in a fixed order. */
export function splitSessions(pageviews: readonly PageView[]): { train: PageView[]; test: BenchSession[] } {
  const splits = assignSplits(pageviews);
  const train: PageView[] = [];
  const bySid = new Map<string, PageView[]>();
  for (const pv of pageviews) {
    const split = splits.get(pv.sid);
    if (split === "train") train.push(pv);
    else if (split === "test") {
      const pages = bySid.get(pv.sid);
      if (pages) pages.push(pv);
      else bySid.set(pv.sid, [pv]);
    }
  }
  const test = [...bySid].map(([sid, pages]) => ({ sid, pages: pages.sort((a, b) => a.depth - b.depth) }));
  test.sort((a, b) => (a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0));
  return { train, test };
}

/**
 * A seeded sample of `n` sessions, bounces included, each cut to `maxPages`
 * pages. `funnelShare` of them are drawn from the sessions that leave a page
 * through a button or form (`isFunnel`), which a uniform sample barely has;
 * the rest, uniformly from the others.
 */
export function sampleSessions(sessions: readonly BenchSession[], n: number, seed: number, maxPages: number, funnelShare = 0): BenchSession[] {
  const random = mulberry32(seed);
  const order = sessions.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const cut = order.map((i) => ({ sid: sessions[i]!.sid, pages: sessions[i]!.pages.slice(0, maxPages) }));
  if (funnelShare <= 0) return cut.slice(0, n);
  const funnel = cut.filter(isFunnel).slice(0, Math.round(n * funnelShare));
  return [...funnel, ...cut.filter((s) => !isFunnel(s)).slice(0, n - funnel.length)];
}

/** The session leaves a page through a button or a form. */
export function isFunnel(session: BenchSession): boolean {
  return session.pages.some((pv, i) => i < session.pages.length - 1 && (pv.trigger === "form" || pv.trigger === "programmatic"));
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DwellOptions {
  /** Multiplies the recorded dwell. */
  scale: number;
  /** Lower bound, so the page settles and its `land` rules run. */
  minMs: number;
  /** Upper bound, so one long page does not dominate the run time. */
  capMs: number;
}

export const DEFAULT_DWELL: DwellOptions = { scale: 1, minMs: 1000, capMs: 10_000 };

export function benchDwell(recordedMs: number, options: DwellOptions = DEFAULT_DWELL): number {
  return Math.round(Math.min(options.capMs, Math.max(options.minMs, recordedMs * options.scale)));
}

/** Where a replayed session starts: the recorded pathname, which the demo's dynamic routes accept as is. */
export function landingPath(pv: Pick<PageView, "route" | "path">): string {
  return pv.path ?? pv.route.replace(/\[[^\]]+\]/g, "1");
}

export type ActionKind = "link" | "button" | "form";

/** An element on the current page that navigates, and the pathname it leads to. */
export interface Candidate {
  kind: ActionKind;
  /** Position among the page's elements of that kind, in document order. */
  index: number;
  pathname: string;
  route: Route;
}

/** The kinds of element to look for, most like the recorded trigger first. */
export function actionOrder(trigger: NavTrigger | undefined): ActionKind[] {
  if (trigger === "form") return ["form", "button", "link"];
  if (trigger === "programmatic") return ["button", "form", "link"];
  return ["link", "button", "form"];
}

/**
 * The element that takes the replay to `next`: of the first kind in
 * `actionOrder(trigger)` that has one, the one leading to the recorded
 * pathname, else a seeded choice among those leading to a template of `next`
 * other than the current page. `undefined` when the page has none, and the
 * replay loads the next page directly instead.
 */
export function chooseAction(
  candidates: readonly Candidate[],
  next: Pick<PageView, "route" | "path">,
  currentPathname: string,
  trigger: NavTrigger | undefined,
  random: () => number,
): Candidate | undefined {
  for (const kind of actionOrder(trigger)) {
    const options = candidates.filter((c) => c.kind === kind && c.route === next.route && c.pathname !== currentPathname);
    const exact = options.find((c) => c.pathname === next.path);
    if (exact) return exact;
    if (options.length > 0) return options[Math.floor(random() * options.length)];
  }
  return undefined;
}
