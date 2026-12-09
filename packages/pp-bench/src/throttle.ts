import { Agent, createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A throttling HTTP proxy in front of the demo, one per replayed session.
 * DevTools network emulation only slows the page's own requests; the browser
 * makes Speculation Rules prefetches itself, and those ran at full speed. Here
 * every request pays the profile's latency before its response headers, the
 * same minimum DevTools applies, and every response body shares one download
 * link (request bodies one upload link), so concurrent requests compete for
 * bandwidth as on one device.
 */
export interface ThrottleProfile {
  latencyMs: number;
  downloadKbps: number;
  uploadKbps: number;
}

export interface Throttle {
  /** The proxy's origin, to use in place of the demo's. */
  url: string;
  close(): Promise<void>;
}

/** Bytes leave in the order they are offered, each after the ones before it, at a fixed rate. */
export class Link {
  private freeAt = 0;
  private readonly bytesPerMs: number;

  constructor(
    kbps: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.bytesPerMs = (kbps * 1000) / 8 / 1000;
  }

  /** How long until `bytes` offered now have crossed the link. */
  reserve(bytes: number): number {
    const now = this.now();
    this.freeAt = Math.max(this.freeAt, now) + bytes / this.bytesPerMs;
    return this.freeAt - now;
  }
}

/** Small enough that responses sharing the link interleave. */
const SLICE = 16 * 1024;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "proxy-connection", "upgrade"]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function forwardable(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.has(name)));
}

async function* paced(source: AsyncIterable<Buffer>, link: Link): AsyncGenerator<Buffer> {
  for await (const chunk of source) {
    for (let i = 0; i < chunk.length; i += SLICE) {
      const slice = chunk.subarray(i, i + SLICE);
      await sleep(link.reserve(slice.length));
      yield slice;
    }
  }
}

export async function startThrottle(target: string, profile: ThrottleProfile): Promise<Throttle> {
  const upstream = new URL(target);
  const agent = new Agent({ keepAlive: true });
  const down = new Link(profile.downloadKbps);
  const up = new Link(profile.uploadKbps);

  const server = createServer((req, res) => {
    const arrived = performance.now();
    const proxied = request({
      agent,
      hostname: upstream.hostname,
      port: upstream.port,
      method: req.method,
      path: req.url,
      headers: forwardable(req.headers),
    });
    const abort = () => proxied.destroy();
    res.on("close", () => {
      if (!res.writableFinished) abort();
    });
    proxied.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.destroy();
    });
    proxied.on("response", async (response) => {
      try {
        await sleep(Math.max(0, arrived + profile.latencyMs - performance.now()));
        res.writeHead(response.statusCode ?? 502, forwardable(response.headers));
        for await (const slice of paced(response, down)) {
          if (!res.write(slice)) await new Promise((resolve) => res.once("drain", resolve));
        }
        res.end();
      } catch {
        res.destroy();
      }
    });
    void (async () => {
      try {
        for await (const slice of paced(req, up)) proxied.write(slice);
        proxied.end();
      } catch {
        abort();
      }
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        agent.destroy();
        server.close(() => resolve());
      }),
  };
}
