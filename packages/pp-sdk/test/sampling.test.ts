import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTelemetry } from "../src/telemetry/telemetry";
import type { SiteConfig } from "../src/telemetry/schema";
import { learningConfig, manifest, resetPage, settle } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers();
  resetPage("/docs");
});

afterEach(() => {
  vi.useRealTimers();
});

function fakeFetch(config: SiteConfig | "fail") {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/v1/config")) {
      if (config === "fail") throw new TypeError("offline");
      return new Response(JSON.stringify(config), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    expect(init?.method).toBe("POST");
    return new Response(null, { status: 204 });
  });
}

function eventPosts(fetchImpl: ReturnType<typeof fakeFetch>) {
  return fetchImpl.mock.calls.filter(([url]) => String(url).includes("/v1/events"));
}

async function session(fetchImpl: ReturnType<typeof fakeFetch>, random = () => 0.5) {
  const sendBeacon = vi.fn(() => true);
  Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });
  const pp = createTelemetry({ site: "docs shop", manifest, fetch: fetchImpl as unknown as typeof fetch, random, allowAutomation: true });
  pp.start();
  const config = await (async () => {
    await settle(10);
    return pp.config;
  })();
  pp.notifyRouteChange("/cart");
  await settle(6_000);
  window.dispatchEvent(new Event("pagehide"));
  pp.stop();
  return { config, sendBeacon, pp };
}

describe("config and sampling", () => {
  test("fetches config for the site from the same-origin endpoint, then uploads", async () => {
    const fetchImpl = fakeFetch(learningConfig);
    const { config, sendBeacon, pp } = await session(fetchImpl);
    expect(config).toEqual(learningConfig);
    expect(fetchImpl.mock.calls[0]![0]).toBe(`/pp/v1/config?site=docs%20shop&sid=${pp.sid}`);
    expect(eventPosts(fetchImpl).length + sendBeacon.mock.calls.length).toBeGreaterThan(0);
  });

  test("sample rate 0 sends nothing", async () => {
    const fetchImpl = fakeFetch({ ...learningConfig, learning_enabled: false, telemetry_sample_rate: 0 });
    const { sendBeacon } = await session(fetchImpl);
    expect(eventPosts(fetchImpl)).toHaveLength(0);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  test("an unreachable config server turns telemetry off", async () => {
    const fetchImpl = fakeFetch("fail");
    const { config, sendBeacon } = await session(fetchImpl);
    expect(config).toBeUndefined();
    expect(eventPosts(fetchImpl)).toHaveLength(0);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  test("the sampling decision is made once per session", async () => {
    const drift = { ...learningConfig, learning_enabled: false, telemetry_sample_rate: 0.02 };
    const first = fakeFetch(drift);
    const a = await session(first, () => 0.01);
    expect(eventPosts(first).length + a.sendBeacon.mock.calls.length).toBeGreaterThan(0);

    const second = fakeFetch(drift);
    const b = await session(second, () => 0.99);
    expect(b.pp.sid).toBe(a.pp.sid);
    expect(eventPosts(second).length + b.sendBeacon.mock.calls.length).toBeGreaterThan(0);

    sessionStorage.clear();
    const third = fakeFetch(drift);
    const c = await session(third, () => 0.99);
    expect(eventPosts(third)).toHaveLength(0);
    expect(c.sendBeacon).not.toHaveBeenCalled();
  });

  test.each([
    ["under automation", { webdriver: true }],
    ["with Global Privacy Control on", { webdriver: false, globalPrivacyControl: true }],
  ])("does not start %s, and resolves no config so the executor stays off", async (_, flags) => {
    for (const [k, v] of Object.entries(flags)) Object.defineProperty(navigator, k, { value: v, configurable: true });
    const fetchImpl = fakeFetch(learningConfig);
    const pp = createTelemetry({ site: "s", manifest, fetch: fetchImpl as unknown as typeof fetch });
    pp.start();
    await expect(pp.config).resolves.toBeUndefined();
    expect(pp.sid).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    for (const k of Object.keys(flags)) Reflect.deleteProperty(navigator, k);
  });

  test("does nothing outside a browser", () => {
    const pp = createTelemetry({ site: "s", manifest, window: undefined });
    vi.stubGlobal("window", undefined);
    expect(() => pp.start()).not.toThrow();
    expect(pp.sid).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
