import { AREA_MIN_MS, HOVER_MIN_MS, MAX_HISTORY, SCROLL_THRESHOLDS, type NavTrigger, type Route, type TelemetryEvent } from "pp-sdk";

/** One stored NDJSON row: an event with the batch envelope and ingest metadata copied on. */
export type StoredEvent = TelemetryEvent & {
  v: number;
  site: string;
  sid: string;
  device: string;
  received_at: string;
};

export { MAX_HISTORY };

/** A completed page view. */
export interface PageView {
  sid: string;
  /** ISO time of the earliest stored row of the session. */
  session_start: string;
  route: Route;
  /** The page's pathname, when the client sent one. */
  path?: string;
  /** Templates of up to `MAX_HISTORY` previous page views in the session, most recent last; `[]` on the first page. */
  history: Route[];
  /** `null` when the session ended on this page. */
  next_route: Route | null;
  /** The next page view's pathname, when there is one and the client sent it. */
  next_path?: string;
  /** How the navigation to the next page view started, when the client saw it. */
  trigger?: NavTrigger;
  scroll_pct: number;
  dwell_ms: number;
  /** Pages viewed in the session so far, including this one. */
  depth: number;
  device: string;
  /** Link templates the pointer rested on for at least `HOVER_MIN_MS`, sorted. */
  hovers: Route[];
  /** Link groups the pointer rested in for at least `AREA_MIN_MS`, sorted. */
  areas: string[];
  /** IDs of the forms the user focused or typed in, sorted. */
  forms: string[];
  /**
   * When each scroll, area, hover, and form condition first held, in ms after
   * the page view started, by condition key. `land` holds at 0 and dwell
   * conditions at their threshold, so they are not listed. Absent from page
   * views built before it was recorded.
   */
  held_at?: Record<string, number>;
}

export type Split = "train" | "validation" | "test";

interface OpenPage {
  route: Route;
  path?: string;
  history: Route[];
  t: number;
  scroll: number;
  depth: number;
  /** `t` of the navigation that left this page, if one was seen. */
  leftAt?: number;
  trigger?: NavTrigger;
  /** Latest `t` of any event on this page, which bounds the dwell of a page the session ended on. */
  lastT: number;
  hovers: Set<Route>;
  areas: Set<string>;
  forms: Set<string>;
  heldAt: Map<string, number>;
}

interface SessionState {
  start: string;
  device: string;
  lastSeenMs: number;
  depth: number;
  /** Templates of the session's last `MAX_HISTORY` page views, most recent last. */
  recent: Route[];
  open?: OpenPage;
}

/**
 * Folds each session's events into page views. Feed a session's rows in
 * `seq` order; a page view is emitted when the next one starts, or when the
 * session is closed (idle or end of input), with `next_route = null`.
 */
export class PageViewBuilder {
  private readonly sessions = new Map<string, SessionState>();

  constructor(private readonly emit: (pv: PageView) => void) {}

  get openSessions(): number {
    return this.sessions.size;
  }

  add(row: StoredEvent): void {
    const seenMs = Date.parse(row.received_at);
    let s = this.sessions.get(row.sid);
    if (!s) {
      s = { start: row.received_at, device: row.device, lastSeenMs: seenMs, depth: 0, recent: [] };
      this.sessions.set(row.sid, s);
    }
    if (row.received_at < s.start) s.start = row.received_at;
    if (seenMs > s.lastSeenMs) s.lastSeenMs = seenMs;

    const open = s.open;
    if (open && row.type !== "pageview" && row.route === open.route) open.lastT = Math.max(open.lastT, row.t);
    switch (row.type) {
      case "pageview":
        if (open) this.close(row.sid, s, open, row.route, (open.leftAt ?? row.t) - open.t, row.path);
        s.depth++;
        s.open = {
          route: row.route,
          ...(row.path !== undefined ? { path: row.path } : {}),
          history: s.recent,
          t: row.t,
          scroll: 0,
          depth: s.depth,
          lastT: row.t,
          hovers: new Set(),
          areas: new Set(),
          forms: new Set(),
          heldAt: new Map(),
        };
        s.recent = [...s.recent, row.route].slice(-MAX_HISTORY);
        break;
      case "scroll":
        if (open && row.route === open.route) {
          open.scroll = Math.max(open.scroll, row.depth_pct);
          for (const threshold of SCROLL_THRESHOLDS) if (row.depth_pct >= threshold) held(open, `scroll:${threshold}`, row.t);
        }
        break;
      // Hover and area events are sent when the rest ends; their rules fired once the rest reached the minimum.
      case "hover":
        if (open && row.route === open.route && row.dwell_ms >= HOVER_MIN_MS) {
          open.hovers.add(row.target_route);
          held(open, `hover:${row.target_route}`, row.t - row.dwell_ms + HOVER_MIN_MS);
        }
        break;
      case "area":
        if (open && row.route === open.route && row.dwell_ms >= AREA_MIN_MS) {
          open.areas.add(row.group);
          held(open, `area:${row.group}`, row.t - row.dwell_ms + AREA_MIN_MS);
        }
        break;
      case "form":
        if (open && row.route === open.route) {
          open.forms.add(row.form);
          held(open, `form:${row.form}`, row.t);
        }
        break;
      case "navigation":
        if (open && row.route === open.route) {
          open.leftAt = row.t;
          open.trigger = row.trigger;
        }
        break;
      default:
        break;
    }
  }

  /** Close sessions with no rows received for `idleMs`; their last page view becomes an exit. */
  closeIdle(nowMs: number, idleMs: number): void {
    for (const [sid, s] of this.sessions) {
      if (nowMs - s.lastSeenMs >= idleMs) this.end(sid, s);
    }
  }

  /** Close every session (end of a replay). */
  finish(): void {
    for (const [sid, s] of this.sessions) this.end(sid, s);
  }

  private end(sid: string, s: SessionState): void {
    if (s.open) this.close(sid, s, s.open, null, (s.open.leftAt ?? s.open.lastT) - s.open.t);
    this.sessions.delete(sid);
  }

  private close(sid: string, s: SessionState, page: OpenPage, next: Route | null, dwell: number, nextPath?: string): void {
    s.open = undefined;
    this.emit({
      sid,
      session_start: s.start,
      route: page.route,
      ...(page.path !== undefined ? { path: page.path } : {}),
      history: page.history,
      next_route: next,
      ...(nextPath !== undefined ? { next_path: nextPath } : {}),
      ...(next !== null && page.trigger !== undefined ? { trigger: page.trigger } : {}),
      scroll_pct: page.scroll,
      dwell_ms: Math.max(0, Math.round(dwell)),
      depth: page.depth,
      device: s.device,
      hovers: [...page.hovers].sort(),
      areas: [...page.areas].sort(),
      forms: [...page.forms].sort(),
      ...(page.heldAt.size ? { held_at: Object.fromEntries([...page.heldAt].sort(([a], [b]) => (a < b ? -1 : 1))) } : {}),
    });
  }
}

/** Record the first time a condition held, relative to the page view's start. */
function held(page: OpenPage, key: string, t: number): void {
  if (!page.heldAt.has(key)) page.heldAt.set(key, Math.max(0, Math.round(t - page.t)));
}

/** Page views from a full set of stored rows: sessions are replayed in `seq` order. */
export function pageViewsFromRows(rows: readonly StoredEvent[]): PageView[] {
  const bySession = new Map<string, StoredEvent[]>();
  for (const row of rows) {
    const list = bySession.get(row.sid);
    if (list) list.push(row);
    else bySession.set(row.sid, [row]);
  }
  const out: PageView[] = [];
  const builder = new PageViewBuilder((pv) => out.push(pv));
  for (const list of bySession.values()) {
    list.sort((a, b) => a.seq - b.seq);
    for (const row of list) builder.add(row);
  }
  builder.finish();
  return out;
}

/**
 * Temporal split by session: sessions ordered by start
 * time, the first 70% train, the next 15% validation, the rest test.
 */
export function assignSplits(pageviews: readonly PageView[]): Map<string, Split> {
  const starts = new Map<string, string>();
  for (const pv of pageviews) {
    const prev = starts.get(pv.sid);
    if (prev === undefined || pv.session_start < prev) starts.set(pv.sid, pv.session_start);
  }
  const ordered = [...starts].sort(([sa, a], [sb, b]) => (a < b ? -1 : a > b ? 1 : sa < sb ? -1 : sa > sb ? 1 : 0));
  const nTrain = Math.floor(ordered.length * 0.7);
  const nValidation = Math.floor(ordered.length * 0.15);
  const splits = new Map<string, Split>();
  ordered.forEach(([sid], i) => splits.set(sid, i < nTrain ? "train" : i < nTrain + nValidation ? "validation" : "test"));
  return splits;
}
