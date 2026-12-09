import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Batcher, packBatches, type Envelope } from "../src/telemetry/batcher";
import { DEFAULT_LIMITS } from "../src/telemetry/limits";
import type { HoverEvent, ScrollEvent, TelemetryEvent } from "../src/telemetry/schema";
import { createDefaultTransport, type SendResult } from "../src/telemetry/transport";
import { fakeTransport } from "./helpers";

const envelope: Envelope = { v: 2, site: "s", sid: "4f0e0000-0000-4000-8000-000000000000" };
const encoder = new TextEncoder();

let seq = 0;
const scroll = (): ScrollEvent => ({ seq: seq++, t: seq * 10, type: "scroll", route: "/docs", depth_pct: 50 });
/** A hover on a link with a long template, so a few events fill a small batch. */
const hover = (length = 150): HoverEvent => ({
  seq: seq++,
  t: seq * 10,
  type: "hover",
  route: "/docs",
  target_route: "/" + "x".repeat(length),
  dwell_ms: 200,
});

describe("packBatches", () => {
  test("splits into valid JSON batches under the byte limit, preserving order", () => {
    const maxBytes = 1_000;
    const events: TelemetryEvent[] = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? hover() : scroll()));
    const { batches, dropped } = packBatches(envelope, events, maxBytes);
    expect(dropped).toEqual([]);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) {
      const bytes = encoder.encode(b.body).length;
      expect(bytes).toBe(b.bytes);
      expect(bytes).toBeLessThanOrEqual(maxBytes);
      const parsed = JSON.parse(b.body);
      expect(parsed).toMatchObject(envelope);
      expect(parsed.events).toEqual(b.events);
    }
    expect(batches.flatMap((b) => b.events)).toEqual(events);
  });

  test("drops a single event larger than the limit", () => {
    const big = hover(190);
    const { batches, dropped } = packBatches(envelope, [scroll(), big], 200);
    expect(dropped).toEqual([big]);
    expect(batches).toHaveLength(1);
  });
});

describe("Batcher", () => {
  let now = 0;
  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make(respond?: () => SendResult) {
    const fake = fakeTransport(respond);
    const batcher = new Batcher({
      limits: DEFAULT_LIMITS,
      url: "/pp/v1/events",
      envelope: () => envelope,
      transport: fake.transport,
      now: () => now,
      scheduleIdle: (cb) => {
        const h = setTimeout(cb, 0);
        return () => clearTimeout(h);
      },
    });
    return { batcher, ...fake };
  }

  const tick = async (ms: number) => {
    now += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };

  test("buffers while pending, then uploads once on", async () => {
    const { batcher, sent } = make();
    for (let i = 0; i < 40; i++) batcher.enqueue(scroll());
    await tick(10_000);
    expect(sent).toHaveLength(0);
    batcher.setGate("on");
    await tick(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.batch.events).toHaveLength(40);
    expect(sent[0]!.url).toBe("/pp/v1/events");
    expect(sent[0]!.mode).toBe("fetch");
  });

  test("flushes at 32 events", async () => {
    const { batcher, sent } = make();
    batcher.setGate("on");
    for (let i = 0; i < 31; i++) batcher.enqueue(scroll());
    await tick(10);
    expect(sent).toHaveLength(0);
    batcher.enqueue(scroll());
    await tick(10);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.batch.events).toHaveLength(32);
  });

  test("flushes 5 s after the first buffered event", async () => {
    const { batcher, sent } = make();
    batcher.setGate("on");
    batcher.enqueue(scroll());
    await tick(4_900);
    expect(sent).toHaveLength(0);
    await tick(200);
    expect(sent).toHaveLength(1);
  });

  test("sorts by seq so late (pending) events keep their order", async () => {
    const { batcher, sent } = make();
    batcher.setGate("on");
    const a = scroll();
    const b = scroll();
    batcher.enqueue(b);
    batcher.enqueue(a);
    batcher.flush();
    await tick(1);
    expect(sent[0]!.batch.events.map((e) => e.seq)).toEqual([a.seq, b.seq]);
  });

  test("requeues on transient failure with exponential backoff", async () => {
    let fail = true;
    const { batcher, sent } = make(() => (fail ? { ok: false, retry: true, status: 503 } : { ok: true }));
    batcher.setGate("on");
    batcher.enqueue(scroll());
    batcher.flush();
    await tick(1);
    expect(sent).toHaveLength(1);
    expect(batcher.size).toBe(1);
    await tick(4_000);
    expect(sent).toHaveLength(1);
    await tick(1_100);
    expect(sent).toHaveLength(2);
    await tick(9_000);
    expect(sent).toHaveLength(2);
    fail = false;
    await tick(1_100);
    expect(sent).toHaveLength(3);
    expect(batcher.size).toBe(0);
  });

  test("drops the batch on a permanent failure", async () => {
    const { batcher, sent } = make(() => ({ ok: false, retry: false, status: 400 }));
    batcher.setGate("on");
    batcher.enqueue(scroll());
    batcher.flush();
    await tick(60_000);
    expect(sent).toHaveLength(1);
    expect(batcher.size).toBe(0);
  });

  test("keeps fetch uploads under the per-minute server limit, leaving room for the beacon", async () => {
    const { batcher, sent } = make();
    batcher.setGate("on");
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j < 32; j++) batcher.enqueue(scroll());
      await tick(1_000);
    }
    expect(sent).toHaveLength(9);
    batcher.flush("beacon");
    await tick(1);
    expect(sent).toHaveLength(10);
    expect(sent[9]!.mode).toBe("beacon");
    batcher.enqueue(scroll());
    await tick(60_000);
    expect(sent.length).toBeGreaterThan(10);
  });

  test("beacon flush sends everything, split into batches under the byte limit", async () => {
    const { batcher, sent } = make();
    const events: TelemetryEvent[] = [];
    for (let i = 0; i < 400; i++) events.push(hover());
    for (let i = 0; i < 5; i++) events.push(scroll());
    // Bypass the size trigger by enqueuing while pending.
    for (const e of events) batcher.enqueue(e);
    batcher.setGate("on");
    batcher.flush("beacon");
    await tick(1);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.every((s) => s.mode === "beacon")).toBe(true);
    for (const s of sent) expect(encoder.encode(s.body).length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxBatchBytes);
    expect(sent.flatMap((s) => s.batch.events)).toEqual(events);
  });

  test("evicts the oldest events when the buffer cap is reached", async () => {
    const { batcher, sent } = make();
    const events = Array.from({ length: DEFAULT_LIMITS.maxBufferEvents + 2 }, () => scroll());
    for (const e of events) batcher.enqueue(e);
    expect(batcher.size).toBe(DEFAULT_LIMITS.maxBufferEvents);
    batcher.setGate("on");
    batcher.flush("beacon");
    await tick(1);
    expect(sent.flatMap((s) => s.batch.events)).toEqual(events.slice(2));
  });

  test("gate off discards the buffer and later events", async () => {
    const { batcher, sent } = make();
    batcher.enqueue(scroll());
    batcher.setGate("off");
    batcher.enqueue(scroll());
    batcher.flush("beacon");
    await tick(10_000);
    expect(sent).toHaveLength(0);
    expect(batcher.size).toBe(0);
  });
});

describe("createDefaultTransport", () => {
  const response = (status: number) => ({ ok: status >= 200 && status < 300, status }) as Response;

  test("posts text/plain with same-origin credentials, keepalive for small bodies", async () => {
    const fetchImpl = vi.fn(async () => response(204));
    const transport = createDefaultTransport(fetchImpl as unknown as typeof fetch, undefined);
    await expect(transport.send("/pp/v1/events", "{}", "fetch")).resolves.toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/pp/v1/events");
    expect(init).toMatchObject({
      method: "POST",
      body: "{}",
      credentials: "same-origin",
      keepalive: true,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
    });
  });

  test.each([
    [429, true],
    [503, true],
    [400, false],
    [413, false],
  ])("status %i -> retry %s", async (status, retry) => {
    const transport = createDefaultTransport((async () => response(status)) as unknown as typeof fetch, undefined);
    await expect(transport.send("/x", "{}", "fetch")).resolves.toEqual({ ok: false, retry, status });
  });

  test("network errors are retryable", async () => {
    const transport = createDefaultTransport((async () => Promise.reject(new TypeError("offline"))) as typeof fetch, undefined);
    await expect(transport.send("/x", "{}", "fetch")).resolves.toEqual({ ok: false, retry: true });
  });

  test("beacon mode uses sendBeacon and falls back to fetch when it is refused", async () => {
    const fetchImpl = vi.fn(async () => response(204));
    const sendBeacon = vi.fn(() => true);
    const transport = createDefaultTransport(fetchImpl as unknown as typeof fetch, { sendBeacon });
    await transport.send("/x", "{}", "beacon");
    expect(sendBeacon).toHaveBeenCalledWith("/x", "{}");
    expect(fetchImpl).not.toHaveBeenCalled();
    sendBeacon.mockReturnValue(false);
    await transport.send("/x", "{}", "beacon");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
