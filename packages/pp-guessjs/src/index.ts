import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);

/** Page-to-page transition counts, `{ from: { to: count } }`: what Guess.js's `reportProvider` returns (its Google Analytics report). */
export type GuessReport = Record<string, Record<string, number>>;

/** Guess.js's default per-connection thresholds (`defaultPrefetchConfig` in guess-webpack 0.4.22). */
export const GUESS_JS_THRESHOLDS = { "4g": 0.15, "3g": 0.3, "2g": 0.45, "slow-2g": 0.6 } as const;

interface Webpack4Stats {
  hasErrors(): boolean;
  toString(options: string): string;
}
type Webpack4 = (config: object) => { run(callback: (err: Error | null, stats: Webpack4Stats) => void): void };

/**
 * The browser runtime guess-webpack 0.4.22 generates for `report`, with its
 * own `GuessPlugin` in delegate mode (how its Next.js integration runs): the
 * script sets `window.__GUESS__.guess()`, which returns the pages likely
 * next from the current one whose probability reaches the connection's
 * threshold, and leaves prefetching to the app.
 *
 * The plugin only works inside a webpack 4 build, so it runs in a build of an
 * empty entry and the script is that build's output. Webpack 4 hashes with
 * MD4, which Node 17+ no longer provides; MD4 is mapped to SHA-256 while the
 * builds run.
 */
export async function buildGuessRuntime(report: GuessReport): Promise<string> {
  const webpack = require("webpack") as Webpack4;
  const { GuessPlugin } = require("guess-webpack") as { GuessPlugin: new (config: object) => object };
  const dir = await mkdtemp(join(tmpdir(), "pp-guessjs-"));
  const createHash = crypto.createHash;
  (crypto as { createHash: typeof crypto.createHash }).createHash = ((algorithm: string, options?: crypto.HashOptions) =>
    createHash(algorithm === "md4" ? "sha256" : algorithm, options)) as typeof crypto.createHash;
  try {
    await writeFile(join(dir, "index.js"), "");
    const compiler = webpack({
      mode: "production",
      context: dir,
      entry: "./index.js",
      output: { path: join(dir, "dist"), filename: "main.js" },
      plugins: [new GuessPlugin({ reportProvider: () => Promise.resolve(report), routeProvider: false, runtime: { delegate: true } })],
    });
    const stats = await new Promise<Webpack4Stats>((resolve, reject) => compiler.run((err, s) => (err ? reject(err) : resolve(s))));
    if (stats.hasErrors()) throw new Error(`guess-webpack build failed:\n${stats.toString("errors-only")}`);
    return await readFile(join(dir, "dist", "main.js"), "utf8");
  } finally {
    (crypto as { createHash: typeof crypto.createHash }).createHash = createHash;
    await rm(dir, { recursive: true, force: true });
  }
}

/** Transitions between pathnames, as a Google Analytics report gives Guess.js: page views that went on to another page. */
export function guessReport(pageviews: Iterable<{ path?: string; next_path?: string }>): GuessReport {
  const report: GuessReport = {};
  for (const pv of pageviews) {
    if (!pv.path || !pv.next_path) continue;
    const row = (report[pv.path] ??= {});
    row[pv.next_path] = (row[pv.next_path] ?? 0) + 1;
  }
  return report;
}
