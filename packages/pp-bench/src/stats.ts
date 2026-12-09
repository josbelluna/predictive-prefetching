import type { NavTrigger, Route } from "pp-sdk";
import type { ActionKind } from "./plan";

/** One prefetch request the page made, as the network saw it. */
export interface PrefetchRequest {
  pathname: string;
  /** `speculation` for a Speculation Rules document prefetch, `router` for a Next.js router prefetch. */
  via: "speculation" | "router";
  /** Encoded bytes received, headers included. */
  bytes: number;
  /** Epoch ms the request was sent, and the response finished; `finished_at` is absent if it never finished. */
  started_at: number;
  finished_at?: number;
}

export interface PageResult {
  pathname: string;
  /** Where the replay went next; `null` on the session's last page. */
  next_pathname: string | null;
  prefetches: PrefetchRequest[];
}

/** One navigation the replay made. */
export interface StepResult {
  from: string;
  to: string;
  route: Route;
  /** The replay went to the recorded pathname, not only to a page of its template; absent for `goto`. */
  exact?: boolean;
  /** How the recorded GA4 session left the page. */
  recorded_trigger: NavTrigger | "none";
  /** What the replay did; `goto` when the page had no element leading to the next template. */
  action: ActionKind | "goto";
  /** A new document loaded. */
  hard: boolean;
  /** Click (or submit) to the destination's ready marker. `null` if the marker never appeared. */
  latency_ms: number | null;
  /** Epoch ms of the click or submit; absent for `goto`. */
  clicked_at?: number;
  /** The destination's pathname was prefetched while the user was on the page. */
  prefetched: boolean;
  /** Hard navigations only: the browser served the document from a Speculation Rules prefetch. */
  served_from_prefetch?: boolean;
  /** Requests the destination still made for its own document or RSC payload after the click, and their bytes. */
  fetched_after_click?: number;
  bytes_after_click?: number;
}

/** Whether a navigation's prefetch had finished when the user clicked. */
export type Timeliness = "timely" | "late" | "none";

/** How early and how well a step's destination was prefetched. */
export interface StepTiming {
  timeliness: Timeliness;
  /** Click time minus the start of the first prefetch of the destination; `null` when it was not prefetched. */
  lead_ms: number | null;
  /** The navigation used a prefetch: a soft navigation whose prefetch finished before the click, or a document the browser served from its prefetch. */
  useful: boolean;
  /** A prefetched soft navigation still fetched the destination's RSC payload after the click (a partial prefetch, or one the router did not reuse). */
  refetched: boolean;
}

export interface SessionResult {
  sid: string;
  pages: PageResult[];
  steps: StepResult[];
  error?: string;
}

export interface Latency {
  n: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
  mean: number | null;
}

export interface TriggerSummary {
  navigations: number;
  recall: number;
  /** Navigations with a timely prefetch that the navigation used, over all navigations. */
  useful_recall: number;
  /** Of the prefetched navigations, the share whose prefetch had finished at the click, and the share still loading. */
  timely: number;
  late: number;
  /** Of the prefetched soft navigations, the share that still fetched the destination's RSC payload after the click. */
  refetched: number;
  /** Click time minus the start of the destination's first prefetch, over prefetched navigations. */
  lead_ms: Latency;
  /** Mean KB the destination still fetched for its own document or RSC payload after the click. */
  kb_after_click: number;
  latency: Latency;
  /** Latency of the navigations whose destination was prefetched, and of those whose was not. */
  latency_prefetched: Latency;
  latency_not_prefetched: Latency;
  /** The same step's latency in the `off` arm minus this arm's, over steps replayed alike in both (set by `attachLatencySaved`). */
  latency_saved?: Latency;
}

export interface ArmSummary {
  arm: string;
  network: string;
  sessions: number;
  failed_sessions: number;
  pageviews: number;
  /** Navigations through a link, button, or form; `goto` steps are left out of latency and recall. */
  navigations: number;
  /** Navigations that went to the recorded pathname, not only to a page of its template. */
  exact: number;
  goto_steps: number;
  /** Navigations that loaded a new document, and how many of those the browser served from a prefetch. */
  hard_navigations: number;
  hard_served_from_prefetch: number;
  latency: Latency;
  recall: number;
  /** Prefetched pathnames the user went to next, over all prefetched pathnames (each counted once per page view). */
  precision: number;
  prefetches_per_pageview: number;
  prefetch_requests: number;
  prefetch_mb: number;
  /** Prefetch bytes for any pathname other than the next page's. */
  wasted_mb: number;
  wasted_mb_per_pageview: number;
  /** All prefetch bytes over the navigations that a prefetch helped (`useful_recall`): the cost of each useful prefetch. */
  kb_per_useful_prefetch: number | null;
  useful_recall: number;
  timely: number;
  late: number;
  refetched: number;
  lead_ms: Latency;
  kb_after_click: number;
  latency_saved?: Latency;
  by_trigger: Record<string, TriggerSummary>;
}

/** The trigger a replayed action stands for, in telemetry's terms. */
export const ACTION_TRIGGER: Record<ActionKind, NavTrigger> = { link: "click", button: "programmatic", form: "form" };

export function percentile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil(q * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]!;
}

export function latency(values: readonly (number | null)[]): Latency {
  const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const mean = sorted.length === 0 ? null : Math.round(sorted.reduce((s, v) => s + v, 0) / sorted.length);
  return { n: sorted.length, p50: percentile(sorted, 0.5), p75: percentile(sorted, 0.75), p95: percentile(sorted, 0.95), mean };
}

const KB = 1024;
const MB = 1024 * 1024;
const round = (x: number, digits = 4) => Number(x.toFixed(digits));
const share = (part: number, whole: number) => (whole === 0 ? 0 : round(part / whole));

/** Timing of a step from the prefetches made on the page it left (requests sent before the click only). */
export function stepTiming(left: PageResult, step: StepResult): StepTiming {
  const clicked = step.clicked_at;
  const own = clicked === undefined ? [] : left.prefetches.filter((p) => p.pathname === step.to && p.started_at <= clicked);
  if (clicked === undefined || own.length === 0) return { timeliness: "none", lead_ms: null, useful: false, refetched: false };
  const timely = own.some((p) => p.finished_at !== undefined && p.finished_at <= clicked);
  return {
    timeliness: timely ? "timely" : "late",
    lead_ms: Math.max(0, Math.round(clicked - Math.min(...own.map((p) => p.started_at)))),
    // The browser reports when it served a document from a prefetch, even one still in flight at the click.
    useful: step.hard ? step.served_from_prefetch === true : timely,
    refetched: !step.hard && (step.fetched_after_click ?? 0) > 0,
  };
}

interface Timed {
  step: StepResult;
  timing: StepTiming;
}

function triggerSummary(timed: readonly Timed[]): TriggerSummary {
  const steps = timed.map((t) => t.step);
  const prefetched = timed.filter((t) => t.timing.timeliness !== "none");
  const prefetchedSoft = prefetched.filter((t) => !t.step.hard);
  return {
    navigations: steps.length,
    recall: share(steps.filter((s) => s.prefetched).length, steps.length),
    useful_recall: share(timed.filter((t) => t.timing.useful).length, steps.length),
    timely: share(prefetched.filter((t) => t.timing.timeliness === "timely").length, prefetched.length),
    late: share(prefetched.filter((t) => t.timing.timeliness === "late").length, prefetched.length),
    refetched: share(prefetchedSoft.filter((t) => t.timing.refetched).length, prefetchedSoft.length),
    lead_ms: latency(prefetched.map((t) => t.timing.lead_ms)),
    kb_after_click: steps.length === 0 ? 0 : round(steps.reduce((sum, s) => sum + (s.bytes_after_click ?? 0), 0) / KB / steps.length, 1),
    latency: latency(steps.map((s) => s.latency_ms)),
    latency_prefetched: latency(steps.filter((s) => s.prefetched).map((s) => s.latency_ms)),
    latency_not_prefetched: latency(steps.filter((s) => !s.prefetched).map((s) => s.latency_ms)),
  };
}

/** Steps through a link, button, or form, with their timing. */
function timedSteps(sessions: readonly SessionResult[]): Timed[] {
  return sessions.flatMap((s) =>
    s.steps.flatMap((step, i) => (step.action === "goto" || !s.pages[i] ? [] : [{ step, timing: stepTiming(s.pages[i]!, step) }])),
  );
}

export function summarize(arm: string, network: string, sessions: readonly SessionResult[]): ArmSummary {
  const pages = sessions.flatMap((s) => s.pages);
  const allSteps = sessions.flatMap((s) => s.steps);
  const timed = timedSteps(sessions);
  const steps = timed.map((t) => t.step);

  let distinct = 0;
  let used = 0;
  let requests = 0;
  let bytes = 0;
  let wasted = 0;
  for (const page of pages) {
    const pathnames = new Set(page.prefetches.map((p) => p.pathname));
    distinct += pathnames.size;
    if (page.next_pathname !== null && pathnames.has(page.next_pathname)) used++;
    for (const p of page.prefetches) {
      requests++;
      bytes += p.bytes;
      if (p.pathname !== page.next_pathname) wasted += p.bytes;
    }
  }

  const byTrigger: Record<string, TriggerSummary> = {};
  for (const trigger of [...new Set(steps.map(triggerOf))].sort()) {
    byTrigger[trigger] = triggerSummary(timed.filter((t) => triggerOf(t.step) === trigger));
  }
  const overall = triggerSummary(timed);
  const useful = timed.filter((t) => t.timing.useful).length;
  return {
    arm,
    network,
    sessions: sessions.length,
    failed_sessions: sessions.filter((s) => s.error !== undefined).length,
    pageviews: pages.length,
    navigations: steps.length,
    exact: share(steps.filter((s) => s.exact).length, steps.length),
    goto_steps: allSteps.length - steps.length,
    hard_navigations: steps.filter((s) => s.hard).length,
    hard_served_from_prefetch: steps.filter((s) => s.served_from_prefetch).length,
    latency: overall.latency,
    recall: overall.recall,
    precision: distinct === 0 ? 0 : round(used / distinct),
    prefetches_per_pageview: pages.length === 0 ? 0 : round(distinct / pages.length, 3),
    prefetch_requests: requests,
    prefetch_mb: round(bytes / MB),
    wasted_mb: round(wasted / MB),
    wasted_mb_per_pageview: pages.length === 0 ? 0 : round(wasted / MB / pages.length),
    kb_per_useful_prefetch: useful === 0 ? null : round(bytes / KB / useful, 1),
    useful_recall: overall.useful_recall,
    timely: overall.timely,
    late: overall.late,
    refetched: overall.refetched,
    lead_ms: overall.lead_ms,
    kb_after_click: overall.kb_after_click,
    by_trigger: byTrigger,
  };
}

function triggerOf(step: StepResult): NavTrigger {
  return ACTION_TRIGGER[step.action as ActionKind];
}

/**
 * Latency saved against a baseline arm, step by step: every arm replays the
 * same sessions, so a step is compared with the same step of the baseline when
 * both went to the same pathname through a link, button, or form.
 */
export function latencySaved(baseline: readonly SessionResult[], arm: readonly SessionResult[]): { overall: Latency; by_trigger: Record<string, Latency> } {
  const base = new Map(baseline.map((s) => [s.sid, s.steps]));
  const saved: { trigger: NavTrigger; ms: number }[] = [];
  for (const s of arm) {
    const other = base.get(s.sid);
    if (!other) continue;
    s.steps.forEach((step, i) => {
      const b = other[i];
      if (!b || step.action === "goto" || b.action === "goto" || b.to !== step.to) return;
      if (step.latency_ms === null || b.latency_ms === null) return;
      saved.push({ trigger: triggerOf(step), ms: b.latency_ms - step.latency_ms });
    });
  }
  const by_trigger: Record<string, Latency> = {};
  for (const trigger of [...new Set(saved.map((s) => s.trigger))].sort()) by_trigger[trigger] = latency(saved.filter((s) => s.trigger === trigger).map((s) => s.ms));
  return { overall: latency(saved.map((s) => s.ms)), by_trigger };
}

/** Add each arm's `latency_saved` against `off`, from the per-session results of the same network. */
export function attachLatencySaved(summary: ArmSummary, baseline: readonly SessionResult[], arm: readonly SessionResult[]): void {
  const { overall, by_trigger } = latencySaved(baseline, arm);
  summary.latency_saved = overall;
  for (const [trigger, l] of Object.entries(by_trigger)) if (summary.by_trigger[trigger]) summary.by_trigger[trigger]!.latency_saved = l;
}
