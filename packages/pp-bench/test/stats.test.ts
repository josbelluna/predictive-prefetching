import { describe, expect, it } from "vitest";
import { latency, latencySaved, percentile, stepTiming, summarize, type PageResult, type SessionResult, type StepResult } from "../src/stats";

describe("percentile", () => {
  it("uses the nearest rank", () => {
    const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(sorted, 0.5)).toBe(50);
    expect(percentile(sorted, 0.95)).toBe(100);
    expect(percentile([], 0.5)).toBeNull();
    expect(latency([30, null, 10, 20])).toEqual({ n: 3, p50: 20, p75: 30, p95: 30, mean: 20 });
  });
});

describe("summarize", () => {
  const MB = 1024 * 1024;
  const sessions: SessionResult[] = [
    {
      sid: "a",
      pages: [
        {
          pathname: "/products/1",
          next_pathname: "/cart",
          prefetches: [
            { pathname: "/cart", via: "router", bytes: MB, started_at: 1_000, finished_at: 1_400 },
            { pathname: "/products/2", via: "router", bytes: MB, started_at: 1_000, finished_at: 1_300 },
          ],
        },
        { pathname: "/cart", next_pathname: "/checkout/shipping", prefetches: [] },
        { pathname: "/checkout/shipping", next_pathname: null, prefetches: [{ pathname: "/checkout/payment", via: "router", bytes: 2 * MB, started_at: 9_000 }] },
      ],
      steps: [
        { from: "/products/1", to: "/cart", route: "/cart", recorded_trigger: "programmatic", action: "button", hard: false, latency_ms: 50, clicked_at: 3_000, prefetched: true, fetched_after_click: 0, bytes_after_click: 0 },
        { from: "/cart", to: "/checkout/shipping", route: "/checkout/shipping", recorded_trigger: "form", action: "form", hard: false, latency_ms: 400, clicked_at: 6_000, prefetched: false, fetched_after_click: 1, bytes_after_click: 2048 },
      ],
    },
    {
      sid: "b",
      pages: [
        { pathname: "/", next_pathname: "/news", prefetches: [] },
        { pathname: "/news", next_pathname: null, prefetches: [] },
      ],
      steps: [{ from: "/", to: "/news", route: "/news", recorded_trigger: "click", action: "goto", hard: true, latency_ms: null, prefetched: false }],
      error: "boom",
    },
  ];

  it("counts precision per page view, wasted bytes, and recall by trigger without goto steps", () => {
    const s = summarize("counter", "4g", sessions);
    expect(s.pageviews).toBe(5);
    expect(s.navigations).toBe(2);
    expect(s.goto_steps).toBe(1);
    expect(s.hard_navigations).toBe(0);
    expect(s.failed_sessions).toBe(1);
    expect(s.recall).toBe(0.5);
    expect(s.precision).toBeCloseTo(1 / 3, 3);
    expect(s.prefetch_mb).toBe(4);
    expect(s.wasted_mb).toBe(3);
    expect(Object.keys(s.by_trigger)).toEqual(["form", "programmatic"]);
    expect(s.by_trigger.programmatic!.recall).toBe(1);
    expect(s.by_trigger.form!.latency.p50).toBe(400);
  });

  it("reports timeliness, useful recall, lead time, bytes after the click, and the cost of each useful prefetch", () => {
    const s = summarize("counter", "4g", sessions);
    expect(s.useful_recall).toBe(0.5);
    expect(s.timely).toBe(1);
    expect(s.late).toBe(0);
    expect(s.refetched).toBe(0);
    expect(s.lead_ms.p50).toBe(2_000);
    expect(s.kb_after_click).toBe(1);
    expect(s.kb_per_useful_prefetch).toBe(4 * 1024);
    expect(s.by_trigger.form).toMatchObject({ useful_recall: 0, kb_after_click: 2 });
  });
});

describe("stepTiming", () => {
  const step = (extra: Partial<StepResult> = {}): StepResult => ({
    from: "/cart",
    to: "/checkout/shipping",
    route: "/checkout/shipping",
    recorded_trigger: "form",
    action: "form",
    hard: false,
    latency_ms: 100,
    clicked_at: 5_000,
    prefetched: true,
    ...extra,
  });
  const page = (prefetches: PageResult["prefetches"]): PageResult => ({ pathname: "/cart", next_pathname: "/checkout/shipping", prefetches });

  it("is timely when a prefetch of the destination finished before the click, and late when it was still loading", () => {
    expect(stepTiming(page([{ pathname: "/checkout/shipping", via: "router", bytes: 1, started_at: 1_000, finished_at: 4_000 }]), step())).toEqual({
      timeliness: "timely",
      lead_ms: 4_000,
      useful: true,
      refetched: false,
    });
    expect(stepTiming(page([{ pathname: "/checkout/shipping", via: "router", bytes: 1, started_at: 4_800, finished_at: 6_000 }]), step())).toMatchObject({
      timeliness: "late",
      lead_ms: 200,
      useful: false,
    });
  });

  it("ignores requests sent after the click, and counts a soft navigation that refetched its payload", () => {
    expect(stepTiming(page([{ pathname: "/checkout/shipping", via: "router", bytes: 1, started_at: 5_100 }]), step()).timeliness).toBe("none");
    const refetch = step({ fetched_after_click: 1, bytes_after_click: 900 });
    expect(stepTiming(page([{ pathname: "/checkout/shipping", via: "router", bytes: 1, started_at: 1_000, finished_at: 2_000 }]), refetch).refetched).toBe(true);
  });

  it("counts a hard navigation as useful only when the browser served its document from the prefetch", () => {
    const done = page([{ pathname: "/checkout/shipping", via: "speculation", bytes: 1, started_at: 1_000, finished_at: 2_000 }]);
    expect(stepTiming(done, step({ hard: true, served_from_prefetch: true })).useful).toBe(true);
    expect(stepTiming(done, step({ hard: true, served_from_prefetch: false })).useful).toBe(false);
    const inFlight = page([{ pathname: "/checkout/shipping", via: "speculation", bytes: 1, started_at: 4_900, finished_at: 5_100 }]);
    expect(stepTiming(inFlight, step({ hard: true, served_from_prefetch: true }))).toMatchObject({ timeliness: "late", useful: true });
  });
});

describe("latencySaved", () => {
  const session = (sid: string, latencies: (number | null)[], to = "/x"): SessionResult => ({
    sid,
    pages: [],
    steps: latencies.map((latency_ms) => ({ from: "/", to, route: to, recorded_trigger: "click", action: "link", hard: false, latency_ms, prefetched: false })),
  });

  it("pairs each step with the same step of the baseline", () => {
    const off = [session("a", [500, 400]), session("b", [300]), session("c", [700], "/y")];
    const arm = [session("a", [100, 450]), session("b", [null]), session("c", [100])];
    const saved = latencySaved(off, arm);
    expect(saved.overall).toMatchObject({ n: 2, p50: -50, mean: 175 });
    expect(saved.by_trigger.click!.n).toBe(2);
  });
});
