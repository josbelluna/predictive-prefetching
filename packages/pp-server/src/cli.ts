import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  actionShares,
  assignSplits,
  buildCatalog,
  compileMapper,
  convertGa4,
  LinkCounter,
  mapperPolicy,
  mlRows,
  oraclePolicy,
  pageViewsFromRows,
  parsePredictionTable,
  pathReport,
  popularityPolicy,
  predictorMetrics,
  replay,
  sameRules,
  synthesize,
  type MapperOptions,
  type PageView,
  type PredictionTable,
  type Split,
} from "pp-core";
import { CounterPredictor, GraphPredictor, type GraphOptions } from "pp-predictors";
import { mapperPath, readGa4Export, readMapper, readRows, readSiteMapper, writeJson, writeMapper, writeNdjson, writeNdjsonShards } from "./store";

const ROOT = resolve(import.meta.dirname, "../../..");
const MAPS_DIR = join(ROOT, "maps");
const SPLITS: readonly Split[] = ["train", "validation", "test"];
// pnpm runs package scripts from the package directory; relative paths are meant from where the user ran pnpm.
const CWD = process.env.INIT_CWD ?? process.cwd();
const path = (p: string) => resolve(CWD, p);

const HELP = `Usage: pnpm --filter pp-server mapper <command> [options]

Commands:
  build       Build a counter or graph mapper from stored events, or compile the ML predictor's table
  ml-export   Export page views with the conditions that held, for the ML predictor (ml/)
  pageviews   Export page views (with train/validation/test split) for offline training and evaluation
  paths       Report whether the concrete page, not just its template, changes where users go next
  synth       Write synthetic sessions for the demo app's routes
  ga4         Convert a GA4 sample export (sql/ga4-export.sql) into stored events
  catalog     Write the pages and exits of converted GA4 events, which the demo's shop renders
  eval        Train counter and graph on the train split; score them and replay their mappers on the test split
              (and the ML predictor's table, when ml/ has written it)

Options:
  --events <dir>        Stored events (default data/events)
  --site <id>           Site ID (default demo)
  --out <path>          Output file
                          build:     maps/<site>/mapper.<method>.json
                          pageviews: data/pageviews.ndjson
                          ml-export: data/ml/<site>.pageviews.ndjson
                          paths:     data/paths.json
                          synth:     data/events/synthetic.ndjson
                          ga4:       data/events/ga4/ga4.ndjson, written as ga4-0001.ndjson, ... (site ga4)
                          catalog:   apps/demo/lib/catalog.json (from --events data/events/ga4 --site ga4)
                          eval:      data/eval/<site>.json
  --in <path>           ga4: an export file or a directory of them (.json, .ndjson, .jsonl, optionally .gz)
                          (default data/ga4)
  --method <name>       build: counter, graph, or ml (default counter)
  --table <path>        build --method ml, eval: the ML predictor's table (default data/ml/<site>.predictions.json)
  --k <n>               build: graph history length, 0 to 3 (default 2)
  --alpha <a>           build: graph smoothing toward the shorter history (default 2)
  --split <name>        build: only use page views from train, validation, or test sessions
  --threshold <p>       build: minimum probability for a target (default 0.2)
  --min-support <n>     build: minimum page views for a rule (default 20)
  --exclude-exits       build, eval: score targets only among page views that went on to another page
  --action-threshold <p> build, eval: minimum probability for a target mostly reached by a button or form
                          (default: the threshold)
                        paths: minimum page views for a page to be reported (default 20)
  --sessions <n>        synth: number of sessions (default 3000)
  --seed <n>            synth: random seed (default 1)
`;

function main(argv: string[]): Promise<void> | void {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      events: { type: "string", default: join(ROOT, "data/events") },
      site: { type: "string", default: "demo" },
      out: { type: "string" },
      method: { type: "string", default: "counter" },
      k: { type: "string" },
      alpha: { type: "string" },
      split: { type: "string" },
      threshold: { type: "string" },
      "min-support": { type: "string" },
      "exclude-exits": { type: "boolean", default: false },
      "action-threshold": { type: "string" },
      sessions: { type: "string", default: "3000" },
      seed: { type: "string", default: "1" },
      in: { type: "string" },
      table: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (values.help || !command) {
    console.log(HELP);
    return;
  }
  const events = path(values.events);
  const site = values.site;
  const table = path(values.table ?? join(ROOT, `data/ml/${site}.predictions.json`));

  switch (command) {
    case "build": {
      const split = values.split as Split | undefined;
      if (split !== undefined && !SPLITS.includes(split)) throw new Error(`--split must be one of ${SPLITS.join(", ")}`);
      const method = values.method;
      if (method !== "counter" && method !== "graph" && method !== "ml") throw new Error("--method must be counter, graph, or ml");
      const out = values.out !== undefined ? path(values.out) : mapperPath(MAPS_DIR, site, method);
      if (method === "ml") {
        return buildMl(events, site, out, table, {
          ...(values.threshold !== undefined ? { threshold: Number(values.threshold) } : {}),
          ...(values["exclude-exits"] ? { excludeExits: true } : {}),
          ...(values["action-threshold"] !== undefined ? { actionThreshold: Number(values["action-threshold"]) } : {}),
          ...(values["min-support"] !== undefined ? { minSupport: Number(values["min-support"]) } : {}),
        });
      }
      const minSupport = values["min-support"] !== undefined ? { minSupport: Number(values["min-support"]) } : {};
      const graph: GraphOptions = {
        ...(values.k !== undefined ? { k: Number(values.k) } : {}),
        ...(values.alpha !== undefined ? { alpha: Number(values.alpha) } : {}),
        ...minSupport,
      };
      return build(events, site, out, split, method, graph, {
        ...(values.threshold !== undefined ? { threshold: Number(values.threshold) } : {}),
          ...(values["exclude-exits"] ? { excludeExits: true } : {}),
          ...(values["action-threshold"] !== undefined ? { actionThreshold: Number(values["action-threshold"]) } : {}),
        ...minSupport,
      });
    }
    case "ml-export":
      return exportMlRows(events, site, path(values.out ?? join(ROOT, `data/ml/${site}.pageviews.ndjson`)));
    case "pageviews":
      return exportPageViews(events, site, path(values.out ?? join(ROOT, "data/pageviews.ndjson")));
    case "paths":
      return reportPaths(
        events,
        site,
        path(values.out ?? join(ROOT, "data/paths.json")),
        values["min-support"] !== undefined ? Number(values["min-support"]) : undefined,
      );
    case "synth":
      return synth(path(values.out ?? join(ROOT, "data/events/synthetic.ndjson")), site, Number(values.sessions), Number(values.seed));
    case "eval": {
      const graph: GraphOptions = {
        ...(values.k !== undefined ? { k: Number(values.k) } : {}),
        ...(values.alpha !== undefined ? { alpha: Number(values.alpha) } : {}),
      };
      return evaluate(events, site, path(values.out ?? join(ROOT, `data/eval/${site}.json`)), graph, readTable(table), {
        ...(values.threshold !== undefined ? { threshold: Number(values.threshold) } : {}),
          ...(values["exclude-exits"] ? { excludeExits: true } : {}),
          ...(values["action-threshold"] !== undefined ? { actionThreshold: Number(values["action-threshold"]) } : {}),
        ...(values["min-support"] !== undefined ? { minSupport: Number(values["min-support"]) } : {}),
      });
    }
    case "catalog":
      return catalog(path(values.events), site, path(values.out ?? join(ROOT, "apps/demo/lib/catalog.json")));
    case "ga4":
      return ga4(
        path(values.in ?? join(ROOT, "data/ga4")),
        path(values.out ?? join(ROOT, "data/events/ga4/ga4.ndjson")),
        values.site === "demo" ? "ga4" : values.site,
      );
    default:
      console.error(`Unknown command "${command}".\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

async function build(
  events: string,
  site: string,
  out: string,
  split: Split | undefined,
  method: "counter" | "graph",
  graph: GraphOptions,
  options: MapperOptions,
): Promise<void> {
  const pageviews = pageViewsFromRows(readRows(events, site));
  const splits = split ? assignSplits(pageviews) : undefined;
  const predictor = method === "graph" ? new GraphPredictor(graph) : new CounterPredictor();
  const links = new LinkCounter();
  const used: PageView[] = [];
  for (const pv of pageviews) {
    if (splits && splits.get(pv.sid) !== split) continue;
    predictor.add(pv);
    links.add(pv);
    used.push(pv);
  }
  if (options.actionThreshold !== undefined) options = { ...options, actionShares: actionShares(used) };

  const previous = out === mapperPath(MAPS_DIR, site, method) ? readSiteMapper(MAPS_DIR, site, method) : readMapper(out);
  const mapper = compileMapper(predictor.table(), { version: (previous?.version ?? 0) + 1, links: links.table() }, options);
  if (sameRules(previous, mapper)) {
    console.log(`${out} is unchanged (version ${previous!.version}, ${predictor.pageviews} page views)`);
    return;
  }
  await writeMapper(out, mapper);
  const nRules = Object.values(mapper.routes).reduce((sum, rules) => sum + rules.length, 0);
  console.log(
    `Wrote ${out}: version ${mapper.version}, ${nRules} rules over ${Object.keys(mapper.routes).length} routes from ${predictor.pageviews} page views${split ? ` (${split} split)` : ""}`,
  );
}

async function exportPageViews(events: string, site: string, out: string): Promise<void> {
  const pageviews = pageViewsFromRows(readRows(events, site));
  const splits = assignSplits(pageviews);
  await writeNdjson(
    out,
    pageviews.map((pv) => ({ ...pv, split: splits.get(pv.sid) })),
  );
  const counts = SPLITS.map((s) => `${s} ${pageviews.filter((pv) => splits.get(pv.sid) === s).length}`).join(", ");
  console.log(`Wrote ${out}: ${pageviews.length} page views from ${splits.size} sessions (${counts})`);
}

async function catalog(events: string, site: string, out: string): Promise<void> {
  const result = buildCatalog(pageViewsFromRows(readRows(events, site)));
  await writeFile(out, JSON.stringify(result) + "\n");
  const exits = Object.values(result.exits).reduce((sum, list) => sum + list.length, 0);
  console.log(`Wrote ${out}: ${result.paths.length} pathnames, ${Object.keys(result.exits).length} with exits, ${exits} exits`);
}

async function reportPaths(events: string, site: string, out: string, minSupport: number | undefined): Promise<void> {
  const report = pathReport(pageViewsFromRows(readRows(events, site)), minSupport !== undefined ? { minSupport } : {});
  await writeJson(out, report);
  const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
  console.log(`Wrote ${out}: ${report.with_paths} of ${report.pageviews} page views have both paths (min support ${report.min_support})`);

  console.log("\nDo pages of one template lead to different choices?");
  if (report.routes.length === 0) console.log("  No template has two pages with enough page views.");
  for (const r of report.routes) {
    console.log(
      `  ${r.route}: ${r.pages} pages, ${r.pages_with_other_top} with a favourite other than "${r.pooled_top}"; ` +
        `Cramér's V ${r.cramers_v}, chi2 ${r.chi2} (df ${r.df}), p ${r.p_value > 0 ? r.p_value.toExponential(1) : "< 1e-300"}`,
    );
  }

  console.log("\nOn one page, how much of the traffic to a template goes to its top pathnames?");
  for (const c of report.concentration.slice(0, 10)) {
    console.log(`  ${c.path} -> ${c.next_route}: ${c.distinct_paths} pathnames, top 1 ${pct(c.top1_share)}, top 2 ${pct(c.top2_share)} (${c.views} views)`);
  }
  const s = report.concentration_summary;
  if (s.rows) console.log(`  Weighted over ${s.rows} rows: top 1 ${pct(s.mean_top1_share)}, top 2 ${pct(s.mean_top2_share)}`);

  const h = report.hit_rate;
  console.log(`\nNext page predicted on ${h.evaluated} test page views (trained on the train split):`);
  console.log(`  template only:                ${pct(h.template)}`);
  console.log(`  exact path, pooled per route: ${pct(h.pooled_at1)} (top 2: ${pct(h.pooled_at2)})`);
  console.log(`  exact path, per page:         ${pct(h.per_page_at1)} (top 2: ${pct(h.per_page_at2)}), own rule on ${pct(h.per_page_coverage)}`);
}

async function synth(out: string, site: string, sessions: number, seed: number): Promise<void> {
  const rows = synthesize({ sessions, seed, site });
  await writeNdjson(out, rows);
  console.log(`Wrote ${out}: ${sessions} sessions, ${rows.length} events`);
}

/** The ML predictor's table; `undefined` when ml/ has not written one. */
function readTable(file: string): PredictionTable | undefined {
  if (!existsSync(file)) return undefined;
  const table = parsePredictionTable(JSON.parse(readFileSync(file, "utf8")));
  if (!table) throw new Error(`${file} is not a prediction table`);
  return table;
}

async function exportMlRows(events: string, site: string, out: string): Promise<void> {
  const pageviews = pageViewsFromRows(readRows(events, site));
  const rows = mlRows(pageviews, assignSplits(pageviews));
  await writeNdjson(out, rows);
  console.log(`Wrote ${out}: ${rows.length} page views, ${rows.reduce((sum, r) => sum + r.conditions.length, 0)} (page view, condition) samples`);
}

/** The ML predictor's table compiled like the others, with links from the same page views it was trained on. */
async function buildMl(events: string, site: string, out: string, file: string, options: MapperOptions): Promise<void> {
  const table = readTable(file);
  if (!table) throw new Error(`${file} does not exist; run the ML predictor first (ml/pp_ml/train.py)`);
  const pageviews = pageViewsFromRows(readRows(events, site));
  const split = table.trained_on.split;
  const splits = split ? assignSplits(pageviews) : undefined;
  const links = new LinkCounter();
  const used = pageviews.filter((pv) => !splits || splits.get(pv.sid) === split);
  for (const pv of used) links.add(pv);
  if (options.actionThreshold !== undefined) options = { ...options, actionShares: actionShares(used) };
  const previous = readMapper(out);
  const mapper = compileMapper(table, { version: (previous?.version ?? 0) + 1, links: links.table() }, options);
  if (sameRules(previous, mapper)) {
    console.log(`${out} is unchanged (version ${previous!.version})`);
    return;
  }
  await writeMapper(out, mapper);
  const nRules = Object.values(mapper.routes).reduce((sum, rules) => sum + rules.length, 0);
  console.log(`Wrote ${out}: version ${mapper.version}, ${nRules} rules over ${Object.keys(mapper.routes).length} routes from ${file}`);
}

async function evaluate(events: string, site: string, out: string, graph: GraphOptions, ml: PredictionTable | undefined, options: MapperOptions): Promise<void> {
  const pageviews = pageViewsFromRows(readRows(events, site));
  const splits = assignSplits(pageviews);
  const train = pageviews.filter((pv) => splits.get(pv.sid) === "train");
  const test = pageviews.filter((pv) => splits.get(pv.sid) === "test");
  if (train.length === 0 || test.length === 0) throw new Error(`site ${site} in ${events} has too few sessions to split`);

  const counter = new CounterPredictor();
  const graphPredictor = new GraphPredictor(graph);
  for (const pv of train) for (const p of [counter, graphPredictor]) p.add(pv);

  if (ml && ml.trained_on.split !== "train") throw new Error(`the ML table was trained on ${ml.trained_on.split ?? "every"} split, not train`);
  if (options.actionThreshold !== undefined) options = { ...options, actionShares: actionShares(train) };
  const tables = [counter.table(), graphPredictor.table(), ...(ml ? [ml] : [])];
  const predictors = tables.map((t) => predictorMetrics(t, test));
  const mappers = {
    counter: compileMapper(counter.table(), { version: 1 }, options),
    graph: compileMapper(graphPredictor.table(), { version: 1 }, options),
    ...(ml ? { ml: compileMapper(ml, { version: 1 }, options) } : {}),
  };
  const replays = [
    replay("counter", mapperPolicy(mappers.counter), test),
    replay("graph", mapperPolicy(mappers.graph), test),
    ...(mappers.ml ? [replay("ml", mapperPolicy(mappers.ml), test)] : []),
    replay("popularity", popularityPolicy(train), test),
    replay("oracle", oraclePolicy, test),
  ];
  await writeJson(out, { site, train_pageviews: train.length, test_pageviews: test.length, options, graph, predictors, replays });

  const pct = (x: number) => `${(100 * x).toFixed(1)}%`.padStart(7);
  const num = (x: number, digits = 3) => x.toFixed(digits).padStart(7);
  console.log(`Wrote ${out}: site ${site}, trained on ${train.length} page views, tested on ${test.length}\n`);
  console.log("Predictor     log loss  nav loss    top-3  contexts  unseen");
  for (const m of predictors) {
    console.log(`${m.method.padEnd(12)} ${num(m.log_loss)}   ${num(m.log_loss_navigations)}  ${pct(m.top3)}  ${String(m.contexts).padStart(8)}  ${pct(m.unseen_routes)}`);
  }
  console.log("\nPolicy       precision   recall  coverage  prefetches/pv");
  for (const r of replays) {
    console.log(`${r.policy.padEnd(12)} ${pct(r.precision)}   ${pct(r.recall)}   ${pct(r.coverage)}  ${num(r.prefetches_per_pageview, 2)}`);
  }
  const triggers = [...new Set(replays.flatMap((r) => Object.keys(r.by_trigger)))].filter((t) => t !== "exit");
  console.log(`\nRecall by navigation trigger (${triggers.map((t) => `${t} ${replays[0]!.by_trigger[t]?.navigations ?? 0}`).join(", ")} navigations)`);
  console.log(`Policy       ${triggers.map((t) => t.padStart(12)).join("")}`);
  for (const r of replays) console.log(`${r.policy.padEnd(12)} ${triggers.map((t) => pct(r.by_trigger[t]?.recall ?? 0).padStart(12)).join("")}`);
  const sec = (x: number | null) => (x === null ? "-" : `${(x / 1000).toFixed(1)} s`);
  console.log(`\nLead time of hits, from the prefetch firing to leaving the page (p25 / median)`);
  console.log(`Policy       ${["all", ...triggers].map((t) => t.padStart(16)).join("")}`);
  for (const r of replays) {
    const cells = [r.lead_ms, ...triggers.map((t) => r.by_trigger[t]?.lead_ms)].map((l) => (l ? `${sec(l.p25)} / ${sec(l.p50)}` : "-").padStart(16));
    console.log(`${r.policy.padEnd(12)} ${cells.join("")}`);
  }
}

async function ga4(input: string, out: string, site: string): Promise<void> {
  const { rows, stats } = convertGa4(readGa4Export(input), { site });
  const base = out.replace(/\.ndjson$/, "");
  const files = await writeNdjsonShards(base, rows);
  console.log(`Wrote ${files.length} files ${base}-*.ndjson: ${stats.sessions_out} sessions (from ${stats.sessions_in} GA4 sessions), ${stats.pageviews} page views, ${rows.length} events, site ${site}`);
  console.log(
    `  unmapped page views ${stats.unmapped_pageviews}, repeated ${stats.repeated_pageviews}, inferred checkout pages ${stats.inferred_pageviews}, rows without a session ${stats.rows_without_session}`,
  );
  console.log(`  forms: ${JSON.stringify(stats.forms)}`);
  console.log(`  navigation triggers: ${JSON.stringify(stats.triggers)}`);
  if (stats.top_unmapped.length) console.log(`  most viewed unmapped paths: ${stats.top_unmapped.map(([p, n]) => `${p} (${n})`).join(", ")}`);
  await writeJson(base + ".stats.json", stats);
}

// `pnpm <script> -- --flag` forwards the `--`, which parseArgs would treat as the end of options.
await main(process.argv.slice(2).filter((arg, i, args) => arg !== "--" || args.indexOf("--") !== i));
