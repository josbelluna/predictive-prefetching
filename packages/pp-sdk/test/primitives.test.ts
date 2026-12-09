import { describe, expect, test } from "vitest";
import { intersectsViewport, scrollDepthPct } from "../src/telemetry/quantize";
import { Session } from "../src/telemetry/session";

describe("quantize", () => {
  test("scroll depth is the share of the document seen", () => {
    expect(scrollDepthPct(0, 800, 4000)).toBe(20);
    expect(scrollDepthPct(3200, 800, 4000)).toBe(100);
    expect(scrollDepthPct(0, 800, 600)).toBe(100);
  });

  test("a rectangle intersects the viewport when any part of it is inside", () => {
    expect(intersectsViewport({ left: 10, top: 10, width: 50, height: 20 }, 1024, 768)).toBe(true);
    expect(intersectsViewport({ left: -40, top: 700, width: 50, height: 100 }, 1024, 768)).toBe(true);
    expect(intersectsViewport({ left: 0, top: 800, width: 50, height: 20 }, 1024, 768)).toBe(false);
    expect(intersectsViewport({ left: 10, top: 10, width: 0, height: 20 }, 1024, 768)).toBe(false);
  });
});

describe("Session", () => {
  const clock = (now: number) => ({ timeOrigin: 1_000_000, now: () => now });

  test("restores sid and seq from storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const a = Session.open(storage, clock(0));
    expect(a.nextSeq()).toBe(0);
    expect(a.nextSeq()).toBe(1);
    const b = Session.open(storage, clock(5_000));
    expect(b.sid).toBe(a.sid);
    expect(b.nextSeq()).toBe(2);
    expect(b.t()).toBe(5_000);
  });

  test("works when storage throws", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const s = Session.open(storage, clock(10));
    expect(s.sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.nextSeq()).toBe(0);
    expect(s.t(20)).toBe(10);
  });
});
