import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Link, startThrottle } from "../src/throttle";

describe("Link", () => {
  it("lets bytes through one after another at its rate", () => {
    let now = 0;
    const link = new Link(8, () => now); // 1 byte per ms
    expect(link.reserve(100)).toBe(100);
    expect(link.reserve(50)).toBe(150);
    now = 1000;
    expect(link.reserve(10)).toBe(10);
  });
});

describe("startThrottle", () => {
  let server: Server;
  let target: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = 0;
      req.on("data", (c: Buffer) => (body += c.length));
      req.on("end", () => {
        res.setHeader("x-received", String(body));
        res.end(req.url === "/big" ? Buffer.alloc(100_000) : "ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    target = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("delays every response by the latency and paces bodies at the download rate", async () => {
    const throttle = await startThrottle(target, { latencyMs: 150, downloadKbps: 4000, uploadKbps: 4000 });
    try {
      let t = performance.now();
      const small = await fetch(`${throttle.url}/small`);
      expect(await small.text()).toBe("ok");
      expect(performance.now() - t).toBeGreaterThanOrEqual(145);

      t = performance.now();
      const big = await fetch(`${throttle.url}/big`);
      expect((await big.arrayBuffer()).byteLength).toBe(100_000);
      // 100 kB at 500 kB/s is 200 ms, after the 150 ms latency.
      expect(performance.now() - t).toBeGreaterThanOrEqual(330);

      const posted = await fetch(`${throttle.url}/post`, { method: "POST", body: "x".repeat(1000) });
      expect(posted.headers.get("x-received")).toBe("1000");
    } finally {
      await throttle.close();
    }
  });
});
