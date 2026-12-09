import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { actionShares, compileMapper, LinkCounter, pageViewsFromRows, parsePredictionTable, type MapperOptions, type PageView, type PredictionTable, type StoredEvent } from "pp-core";
import { buildGuessRuntime, guessReport } from "pp-guessjs";
import { CounterPredictor, GraphPredictor } from "pp-predictors";
import { compileManifest, EXPERIMENT_ARMS, type ExperimentArm, type NavigationEvent, type RouteManifest } from "pp-sdk";
import { sessionsPath, versionedPath } from "./output";
import { DEFAULT_DWELL, isFunnel, readRows, sampleSessions, splitSessions, type BenchSession } from "./plan";
import { NETWORKS, replaySession, type NetworkName, type ReplayOptions } from "./replay";
import { start, listening, type Running } from "./servers";
import { attachLatencySaved, latency, summarize, type ArmSummary, type SessionResult } from "./stats";

const ROOT = resolve(import.meta.dirname, "../../..");
const CWD = process.env.INIT_CWD ?? process.cwd();
const path = (p: string) => resolve(CWD, p);
/** The site ID the demo app sends; mappers trained on any dataset are served under it. */
const DEMO_SITE = "demo";
/** The demo's cart form has no `action`; its submit handler goes here. */
const FORM_TARGETS = { checkout: "/checkout/shipping" };
const DEFAULT_ARMS: ExperimentArm[] = ["off", "stock", "counter", "graph", "guessjs", "speculation"];
const DEMO_DIST_DIR = ".next-bench";

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

const HELP = `Usage: pnpm --filter pp-bench bench [options]

Replays a sample of test-split sessions in Chromium against the built demo
app, once per experiment arm and network profile, and reports navigation
latency, prefetch precision and recall, wasted bytes, and whether prefetches
finished before the click and were used, by trigger. Latency saved is paired
against the off arm, step by step, so include off in --arms.

It builds the demo into apps/demo/${DEMO_DIST_DIR} (pointed at the bench's pp-server) and
starts it and pp-server on their own ports, so a running \`pnpm start\` or
\`pnpm dev\` is left alone.

Options:
  --events <dir>        Stored events (default data/events/ga4)
  --site <id>           Site ID of the stored events (default ga4)
  --sessions <n>        Test sessions to replay per arm (default 300)
  --funnel-share <x>    Share of the sessions drawn from those that leave a page through a
                        button or form, which a uniform sample barely has (default 0: uniform)
  --max-pages <n>       Pages replayed per session at most (default 12)
  --seed <n>            Sampling and link-choice seed (default 1)
  --arms <list>         Comma-separated arms (default ${DEFAULT_ARMS.join(",")}, and ml when its table exists)
  --networks <list>     Comma-separated profiles: ${Object.keys(NETWORKS).join(", ")} (default all)
  --dwell-scale <x>     Multiplies recorded dwell times (default ${DEFAULT_DWELL.scale})
  --dwell-min <ms>      Shortest dwell (default ${DEFAULT_DWELL.minMs})
  --dwell-cap <ms>      Longest dwell (default ${DEFAULT_DWELL.capMs})
  --hover-ms <ms>       Pointer rest before each click (default 300)
  --exclude-exits       Compile the mappers scoring targets only among page views that went on to another page
  --action-threshold <p> Compile the mappers with this minimum probability for targets mostly reached by a button or form
  --concurrency <n>     Sessions replayed at once (default 4)
  --demo-port <n>       Port for the demo (default 3100)
  --server-port <n>     Port for pp-server (default 4400)
  --skip-build          Reuse the last bench build of the demo (same --server-port)
  --ml-table <path>     The ML predictor's table, trained on the train split by ml/; needed by the ml arm
                        (default data/ml/<site>.predictions.json)
  --out <path>          Summary JSON (default data/bench/<site>.json; per-session results next to it).
                        When it exists, the results go to <name>.v2.json, <name>.v3.json, ...
  --overwrite           Replace an existing summary at --out instead of writing a new version
  --headed              Show the browser
`;

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      events: { type: "string", default: join(ROOT, "data/events/ga4") },
      site: { type: "string", default: "ga4" },
      sessions: { type: "string", default: "300" },
      "funnel-share": { type: "string", default: "0" },
      "max-pages": { type: "string", default: "12" },
      seed: { type: "string", default: "1" },
      arms: { type: "string" },
      networks: { type: "string", default: Object.keys(NETWORKS).join(",") },
      "dwell-scale": { type: "string", default: String(DEFAULT_DWELL.scale) },
      "dwell-min": { type: "string", default: String(DEFAULT_DWELL.minMs) },
      "dwell-cap": { type: "string", default: String(DEFAULT_DWELL.capMs) },
      "hover-ms": { type: "string", default: "300" },
      "exclude-exits": { type: "boolean", default: false },
      "action-threshold": { type: "string" },
      concurrency: { type: "string", default: "4" },
      "demo-port": { type: "string", default: "3100" },
      "server-port": { type: "string", default: "4400" },
      "skip-build": { type: "boolean", default: false },
      out: { type: "string" },
      "ml-table": { type: "string" },
      headed: { type: "boolean", default: false },
      overwrite: { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return void console.log(HELP);

  const site = values.site;
  const tableFile = path(values["ml-table"] ?? join(ROOT, `data/ml/${site}.predictions.json`));
  const defaultArms = existsSync(tableFile) ? [...DEFAULT_ARMS, "ml"] : DEFAULT_ARMS;
  const arms = (values.arms ?? defaultArms.join(",")).split(",").map((a) => a.trim()) as ExperimentArm[];
  for (const arm of arms) if (!EXPERIMENT_ARMS.includes(arm)) throw new Error(`unknown arm ${arm}; expected ${EXPERIMENT_ARMS.join(", ")}`);
  const networks = values.networks.split(",").map((n) => n.trim()) as NetworkName[];
  for (const n of networks) if (!(n in NETWORKS)) throw new Error(`unknown network ${n}; expected ${Object.keys(NETWORKS).join(", ")}`);
  const requestedOut = path(values.out ?? join(ROOT, `data/bench/${site}.json`));
  const work = join(ROOT, "data/bench/work");
  const serverPort = Number(values["server-port"]);

  const pageviews = pageViewsFromRows(readRows(path(values.events), site));
  const { train, test } = splitSessions(pageviews);
  if (train.length === 0 || test.length === 0) throw new Error(`site ${site} in ${values.events} has too few sessions to split`);
  const sessions = sampleSessions(test, Number(values.sessions), Number(values.seed), Number(values["max-pages"]), Number(values["funnel-share"]));
  console.log(
    `${site}: ${train.length} train page views; replaying ${sessions.length} of ${test.length} test sessions ` +
      `(${sessions.reduce((s, x) => s + x.pages.length, 0)} page views, ${sessions.filter(isFunnel).length} leaving a page through a button or form)`,
  );

  const ml = existsSync(tableFile) ? parsePredictionTable(JSON.parse(readFileSync(tableFile, "utf8"))) : undefined;
  if (arms.includes("ml") && !ml) throw new Error(`the ml arm needs a prediction table at ${tableFile}; run the ML predictor first (ml/pp_ml/train.py)`);
  if (ml && ml.trained_on.split !== "train") throw new Error(`${tableFile} was trained on ${ml.trained_on.split ?? "every"} split, not train`);

  await rm(work, { recursive: true, force: true });
  const rules = await writeMappers(train, ml, join(work, "maps"), {
    excludeExits: values["exclude-exits"],
    ...(values["action-threshold"] !== undefined ? { actionThreshold: Number(values["action-threshold"]) } : {}),
  });
  console.log(`Mappers trained on the train split: ${Object.entries(rules).map(([m, n]) => `${m} ${n} rules`).join(", ")}`);

  const manifest = JSON.parse(readFileSync(join(ROOT, "apps/demo/manifest.json"), "utf8")) as RouteManifest;
  const matcher = compileManifest(manifest);
  const baseUrl = `http://localhost:${values["demo-port"]}`;
  if (await listening(`http://localhost:${serverPort}/`)) throw new Error(`port ${serverPort} is in use; pass another --server-port`);
  if (await listening(baseUrl)) throw new Error(`${baseUrl} is in use; pass another --demo-port`);

  // Next.js fixes rewrites at build time, so the demo build must point at the bench's pp-server.
  const demoEnv = { ...process.env, PP_SERVER_URL: `http://localhost:${serverPort}`, PP_DEMO_DIST_DIR: DEMO_DIST_DIR };
  if (!values["skip-build"]) {
    console.log(`Building the demo into apps/demo/${DEMO_DIST_DIR}`);
    run("pnpm", ["--filter", "pp-sdk", "build"], process.env);
    run("pnpm", ["--filter", "pp-next", "build"], process.env);
    run("pnpm", ["--filter", "pp-demo", "build"], demoEnv);
  } else if (!existsSync(join(ROOT, "apps/demo", DEMO_DIST_DIR, "BUILD_ID"))) {
    throw new Error(`there is no bench build of the demo in apps/demo/${DEMO_DIST_DIR}; run without --skip-build`);
  }
  const demo: Running = await start("demo", "pnpm", ["--filter", "pp-demo", "exec", "next", "start", "--port", values["demo-port"]], {
    cwd: ROOT,
    env: demoEnv,
    readyUrl: baseUrl,
  });

  const browser = await chromium.launch({ headless: !values.headed });
  const summaries: (ArmSummary & { telemetry: ReturnType<typeof telemetrySummary> })[] = [];
  const details: (SessionResult & { arm: string; network: string })[] = [];
  try {
    for (const network of networks) {
      const byArm = new Map<string, SessionResult[]>();
      for (const arm of arms) {
        const events = join(work, "events", `${arm}-${network}`);
        const server = await start("pp-server", "pnpm", ["--filter", "pp-server", "start"], {
          cwd: ROOT,
          env: {
            ...process.env,
            PORT: String(serverPort),
            PP_SITE: DEMO_SITE,
            PP_ARMS: `${arm}:1`,
            PP_LEARNING: "false",
            PP_MAPS_DIR: join(work, "maps"),
            PP_DATA_DIR: events,
          },
          readyUrl: `http://localhost:${serverPort}/pp/v1/config?site=${DEMO_SITE}`,
        });
        const options: ReplayOptions = {
          baseUrl,
          network,
          dwell: { scale: Number(values["dwell-scale"]), minMs: Number(values["dwell-min"]), capMs: Number(values["dwell-cap"]) },
          hoverMs: Number(values["hover-ms"]),
          readyTimeoutMs: network === "slow-3g" ? 60_000 : 20_000,
          matcher,
          formTargets: FORM_TARGETS,
          seed: Number(values.seed),
        };
        const startedAt = Date.now();
        let results: SessionResult[];
        try {
          let done = 0;
          // Whole lines: pnpm forwards a child's output line by line, so a `\r` progress line never shows.
          results = await pool(sessions, Number(values.concurrency), async (s) => {
            const result = await replaySession(browser, s, options);
            done++;
            if (done % 25 === 0 || done === sessions.length) {
              const elapsed = (Date.now() - startedAt) / 1000;
              const left = Math.round((elapsed / done) * (sessions.length - done) / 60);
              console.log(`  ${network} ${arm}: ${done}/${sessions.length} sessions, ${Math.round(elapsed / 60)} min, about ${left} min left`);
            }
            return result;
          });
        } finally {
          await server.stop();
        }
        const summary = { ...summarize(arm, network, results), telemetry: telemetrySummary(events) };
        summaries.push(summary);
        byArm.set(arm, results);
        details.push(...results.map((r) => ({ ...r, arm, network })));
        console.log(
          `  ${network} ${arm}: ${summary.navigations} navigations (${pct(summary.exact)} to the recorded pathname, ${summary.goto_steps} loaded directly; ` +
            `${summary.hard_navigations} hard, ${summary.hard_served_from_prefetch} served from a prefetch), ` +
            `p50 ${summary.latency.p50} ms, recall ${pct(summary.recall)}, useful recall ${pct(summary.useful_recall)}, ` +
            `${summary.failed_sessions} failed sessions (${Math.round((Date.now() - startedAt) / 1000)} s)`,
        );
      }
      const off = byArm.get("off");
      if (off) {
        for (const s of summaries.filter((x) => x.network === network && x.arm !== "off")) attachLatencySaved(s, off, byArm.get(s.arm)!);
      }
    }
  } finally {
    await browser.close();
    await demo.stop();
  }

  const options = { ...values, events: path(values.events), sessions: sessions.length, test_sessions: test.length, train_pageviews: train.length };
  const out = values.overwrite ? requestedOut : versionedPath(requestedOut);
  await mkdir(resolve(out, ".."), { recursive: true });
  await writeFile(out, JSON.stringify({ site, ran_at: new Date().toISOString(), options, rules, summaries }, null, 2) + "\n");
  const detailsOut = sessionsPath(out);
  await writeFile(detailsOut, details.map((d) => JSON.stringify(d)).join("\n") + "\n");
  console.log(`\nWrote ${out} and ${detailsOut}`);
  print(summaries);
}

async function writeMappers(train: readonly PageView[], ml: PredictionTable | undefined, dir: string, options: MapperOptions): Promise<Record<string, number>> {
  const counter = new CounterPredictor();
  const graph = new GraphPredictor();
  const links = new LinkCounter();
  for (const pv of train) {
    counter.add(pv);
    graph.add(pv);
    links.add(pv);
  }
  if (options.actionThreshold !== undefined) options = { ...options, actionShares: actionShares(train) };
  // Guess.js predicts concrete pages, so every mapper names the learned pathnames too.
  const meta = { version: 1, links: links.table() };
  const mappers = {
    counter: compileMapper(counter.table(), meta, options),
    graph: compileMapper(graph.table(), meta, options),
    ...(ml ? { ml: compileMapper(ml, meta, options) } : {}),
  };
  await mkdir(join(dir, DEMO_SITE), { recursive: true });
  const rules: Record<string, number> = {};
  for (const [method, mapper] of Object.entries(mappers)) {
    await writeFile(join(dir, DEMO_SITE, `mapper.${method}.json`), JSON.stringify(mapper));
    rules[method] = Object.values(mapper.routes).reduce((sum, r) => sum + r.length, 0);
  }
  // The guessjs arm's runtime: Guess.js's own plugin over the train split's pathname transitions, as from a GA report.
  const report = guessReport(train);
  const runtime = await buildGuessRuntime(report);
  await writeFile(join(dir, DEMO_SITE, "guess.runtime.js"), runtime);
  const transitions = Object.values(report).reduce((sum, row) => sum + Object.keys(row).length, 0);
  console.log(`Guess.js runtime: ${Object.keys(report).length} pages, ${transitions} transitions, ${(runtime.length / 1024).toFixed(0)} KB`);
  return rules;
}

/** What the SDK's own telemetry saw during the run: it times soft navigations only (hard ones report `latency_ms: null`). */
function telemetrySummary(dir: string) {
  const rows: StoredEvent[] = [];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((f) => f.endsWith(".ndjson"))) {
      for (const line of readFileSync(join(dir, name), "utf8").split("\n")) if (line.trim()) rows.push(JSON.parse(line) as StoredEvent);
    }
  }
  const navigations = rows.filter((r): r is StoredEvent & NavigationEvent => r.type === "navigation");
  return {
    navigations: navigations.length,
    was_prefetched: navigations.length === 0 ? 0 : Number((navigations.filter((n) => n.was_prefetched).length / navigations.length).toFixed(4)),
    soft_latency: latency(navigations.filter((n) => !n.hard).map((n) => n.latency_ms)),
    prefetch_events: rows.filter((r) => r.type === "prefetch").length,
  };
}

async function pool<T, R>(items: readonly T[], concurrency: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await run(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return results;
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const ms = (x: number | null) => (x === null ? "-" : String(x)).padStart(6);

function print(summaries: readonly ArmSummary[]): void {
  for (const network of [...new Set(summaries.map((s) => s.network))]) {
    const rows = summaries.filter((s) => s.network === network);
    console.log(`\n${network}: latency (ms), prefetch accuracy, and bytes`);
    console.log("Arm             p50    p75    p95   recall  precision  prefetches/pv  MB  wasted MB/pv");
    for (const s of rows) {
      console.log(
        `${s.arm.padEnd(12)} ${ms(s.latency.p50)} ${ms(s.latency.p75)} ${ms(s.latency.p95)}  ${pct(s.recall).padStart(7)}  ${pct(s.precision).padStart(9)}  ` +
          `${s.prefetches_per_pageview.toFixed(2).padStart(13)}  ${s.prefetch_mb.toFixed(1).padStart(4)}  ${s.wasted_mb_per_pageview.toFixed(4).padStart(11)}`,
      );
    }
    console.log(`\n${network}: timeliness and usability of prefetches`);
    console.log("Arm         useful recall  timely   late  refetched  lead p50  KB after click  KB/useful  saved p50  saved mean");
    for (const s of rows) {
      console.log(
        `${s.arm.padEnd(12)} ${pct(s.useful_recall).padStart(12)}  ${pct(s.timely).padStart(6)} ${pct(s.late).padStart(6)}  ${pct(s.refetched).padStart(9)}  ` +
          `${ms(s.lead_ms.p50)}    ${s.kb_after_click.toFixed(1).padStart(12)}  ${(s.kb_per_useful_prefetch?.toFixed(1) ?? "-").padStart(9)}  ` +
          `${ms(s.latency_saved?.p50 ?? null)}     ${ms(s.latency_saved?.mean ?? null)}`,
      );
    }
    const triggers = [...new Set(rows.flatMap((s) => Object.keys(s.by_trigger)))];
    console.log(`\n${network}: by trigger (navigations, recall, useful recall, p50 ms, p50 saved ms)`);
    console.log(`Arm         ${triggers.map((t) => t.padStart(34)).join("")}`);
    for (const s of rows) {
      const cells = triggers.map((t) => {
        const b = s.by_trigger[t];
        return (b ? `${b.navigations}  ${pct(b.recall)}  ${pct(b.useful_recall)}  ${b.latency.p50 ?? "-"}  ${b.latency_saved?.p50 ?? "-"}` : "-").padStart(34);
      });
      console.log(`${s.arm.padEnd(12)}${cells.join("")}`);
    }
  }
}

// `pnpm <script> -- --flag` forwards the `--`, which parseArgs would treat as the end of options.
main(process.argv.slice(2).filter((arg, i, args) => arg !== "--" || args.indexOf("--") !== i)).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
