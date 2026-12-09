export type SendMode = "fetch" | "beacon";

export type SendResult =
  | { ok: true }
  /** `retry` is true for transient failures (network, 429, 5xx). */
  | { ok: false; retry: boolean; status?: number };

export interface Transport {
  send(url: string, body: string, mode: SendMode): Promise<SendResult>;
}

/** Same as `fetch`'s keepalive in-flight cap in Chromium. */
const KEEPALIVE_LIMIT_BYTES = 64 * 1024;

/**
 * Default transport. Bodies are sent as `text/plain`
 * so a cross-origin deployment never triggers a CORS preflight. Credentials are
 * same-origin only, so HTTP basic auth in front of a site still applies; the
 * `/pp` proxy decides which headers reach pp-server.
 */
export function createDefaultTransport(
  fetchImpl: typeof fetch | undefined = globalThis.fetch?.bind(globalThis),
  nav: Pick<Navigator, "sendBeacon"> | undefined = globalThis.navigator,
): Transport {
  const viaFetch = async (url: string, body: string): Promise<SendResult> => {
    if (!fetchImpl) return { ok: false, retry: false };
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        body,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        credentials: "same-origin",
        keepalive: body.length < KEEPALIVE_LIMIT_BYTES,
      });
      if (res.ok) return { ok: true };
      return { ok: false, retry: res.status === 429 || res.status >= 500, status: res.status };
    } catch {
      return { ok: false, retry: true };
    }
  };

  return {
    send(url, body, mode) {
      if (mode === "beacon" && typeof nav?.sendBeacon === "function") {
        // A string body is sent as text/plain;charset=UTF-8.
        if (nav.sendBeacon(url, body)) return Promise.resolve({ ok: true });
      }
      return viaFetch(url, body);
    },
  };
}
