/**
 * pp-server:
 *
 *   GET  /pp/v1/config?site=<id>   mode, learning_enabled, sample rate, mapper URL
 *   POST /pp/v1/events             validate, append NDJSON, update counts in learning mode
 *   GET  /pp/v1/mapper?site=<id>&method=<counter|graph|ml>
 *                                  the current mapper of that method (default PP_MAPPER)
 *   GET  /pp/v1/guess.js?site=<id> the Guess.js runtime for the guessjs arm (maps/<site>/guess.runtime.js)
 *   GET  /pp/_debug/stats          counters since start
 *   GET  /pp/_debug/learnings      per-route learnings page (data at learnings.json)
 *   POST /pp/_debug/flush          rebuild the mapper now instead of waiting for PP_REBUILD_MS
 *
 * The /pp/_debug/ endpoints are for development; PP_DEBUG=false turns them off.
 * Pages are not served here: the demo is the Next.js app in apps/demo, which
 * rewrites /pp/* to this server.
 */
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { compileMapper, LinkCounter, PageViewBuilder, pageViewsFromRows, sameRules, type StoredEvent } from "pp-core";
import { CounterPredictor, GraphPredictor } from "pp-predictors";
import { compileManifest, MAPPER_METHODS, type Mapper, type MapperMethod, type Mode, type SiteConfig } from "pp-sdk";
import { assignArm, configForArm, parseArms, validateConfigRequest } from "./arms";
import { manifestPath, readManifest } from "./config";
import { buildLearnings } from "./learnings";
import { appendRows, mapperPath, readRows, readSiteMapper, toRows, writeMapper } from "./store";
import { deviceClass, hostAllowed, validateBatch } from "./validate";

const ROOT = resolve(import.meta.dirname, "../../..");
const PUBLIC_DIR = resolve(import.meta.dirname, "../public");
const MANIFEST_FILE = manifestPath(process.env.PP_MANIFEST, process.cwd(), join(ROOT, "apps/demo/manifest.json"));
const PORT = Number(process.env.PORT ?? 4321);
const SITE = process.env.PP_SITE ?? "demo";
const MODE = (process.env.PP_MODE ?? "mapper") as Mode;
const METHOD = (process.env.PP_MAPPER ?? "counter") as MapperMethod;
const ARMS = parseArms(process.env.PP_ARMS ?? "counter:1");
const SAMPLE_RATE = Number(process.env.PP_SAMPLE_RATE ?? 1);
const REBUILD_MS = Number(process.env.PP_REBUILD_MS ?? 3_600_000);
const DATA_DIR = resolve(process.env.PP_DATA_DIR ?? join(ROOT, "data/events"));
const MAPS_DIR = resolve(process.env.PP_MAPS_DIR ?? join(ROOT, "maps"));
const MAPPER_FILE = mapperPath(MAPS_DIR, SITE, METHOD);
// The ML mapper is trained offline; the counter and graph learn live unless the server is frozen.
const LEARNING = (process.env.PP_LEARNING ?? "true") === "true";
const GRAPH_K = process.env.PP_GRAPH_K === undefined ? undefined : Number(process.env.PP_GRAPH_K);
const GRAPH_ALPHA = process.env.PP_GRAPH_ALPHA === undefined ? undefined : Number(process.env.PP_GRAPH_ALPHA);
const DEBUG = (process.env.PP_DEBUG ?? "true") === "true";
/** Page views a rule needs while learning only from new data, low enough to see rules form in one sitting. */
const FRESH_MIN_SUPPORT = Number(process.env.PP_FRESH_MIN_SUPPORT ?? 3);
/** With new data only, one tester is one session, so their own clicks must be enough to rank links. */
const FRESH_LINK_MIN_SESSIONS = Number(process.env.PP_FRESH_LINK_MIN_SESSIONS ?? 1);
/** Hosts (with port, if not the default) whose batches are stored, comma-separated; unset accepts every host. */
const ALLOWED_HOSTS = process.env.PP_ALLOWED_HOSTS
  ? new Set(process.env.PP_ALLOWED_HOSTS.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean))
  : undefined;
const MAX_BODY_BYTES = 60 * 1024;
const MAX_BATCHES_PER_MINUTE = 10;
const SESSION_IDLE_MS = 30 * 60_000;

if (!["off", "mapper"].includes(MODE)) throw new Error(`PP_MODE must be off or mapper`);
if (!MAPPER_METHODS.includes(METHOD)) throw new Error(`PP_MAPPER must be one of ${MAPPER_METHODS.join(", ")}`);

const manifest = readManifest(MANIFEST_FILE);
const knownRoutes = new Set(manifest.routes);
const matcher = compileManifest(manifest);

const stats = {
  batches: 0,
  events: 0,
  bytes: 0,
  rejected: { 400: 0, 403: 0, 413: 0, 429: 0 } as Record<number, number>,
  droppedUnknownRoute: 0,
  droppedPath: 0,
  byType: {} as Record<string, number>,
  sessions: new Set<string>(),
  rebuilds: 0,
};
const recentBatches = new Map<string, number[]>();

// --- Mappers -----------------------------------------------------------------

/** The counter and the graph learn from the same page views, so their mappers can be compared on the same traffic. */
type OnlineMethod = "counter" | "graph";
const ONLINE_METHODS: readonly OnlineMethod[] = ["counter", "graph"];
type OnlinePredictor = CounterPredictor | GraphPredictor;

function makePredictor(method: OnlineMethod): OnlinePredictor {
  if (method === "counter") return new CounterPredictor();
  return new GraphPredictor({ ...(GRAPH_K !== undefined ? { k: GRAPH_K } : {}), ...(GRAPH_ALPHA !== undefined ? { alpha: GRAPH_ALPHA } : {}) });
}

const makePredictors = (): Record<OnlineMethod, OnlinePredictor> => ({
  counter: makePredictor("counter"),
  graph: makePredictor("graph"),
});

const mappers = new Map<MapperMethod, Mapper | undefined>(MAPPER_METHODS.map((m) => [m, readSiteMapper(MAPS_DIR, SITE, m)]));
/** Generated offline by pp-guessjs; read once, like a frozen mapper. */
const GUESS_RUNTIME_FILE = join(MAPS_DIR, SITE, "guess.runtime.js");
const guessRuntime = existsSync(GUESS_RUNTIME_FILE) ? readFileSync(GUESS_RUNTIME_FILE, "utf8") : undefined;
const predictors = makePredictors();
/** Which URL of each template visitors chose, shared by both mappers. */
let links = new LinkCounter();
/**
 * Set while the counter and graph learn only from events received after this
 * time (the demo's "new data only" switch). Stored events stay on disk, and
 * mapper files are not overwritten, so turning it off or restarting the
 * server returns to rules from every stored event.
 */
let freshSince: Date | undefined;
const mapperOptions = () => (freshSince ? { minSupport: FRESH_MIN_SUPPORT } : {});
const linkOptions = () => (freshSince ? { minSessions: FRESH_LINK_MIN_SESSIONS } : {});
const pageViews = new PageViewBuilder((pv) => {
  for (const method of ONLINE_METHODS) predictors[method].add(pv);
  links.add(pv);
});

function config(sid: string): SiteConfig {
  return configForArm({
    arm: assignArm(sid, ARMS),
    configuredMode: MODE,
    learningEnabled: LEARNING,
    sampleRate: SAMPLE_RATE,
    site: SITE,
    mapperVersions: Object.fromEntries(
      MAPPER_METHODS.flatMap((method) => {
        const version = mappers.get(method)?.version;
        return version === undefined ? [] : [[method, version]];
      }),
    ),
  });
}

function feed(rows: readonly StoredEvent[]): void {
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) pageViews.add(row);
}

let frozenPredictors: Record<OnlineMethod, OnlinePredictor> | undefined;

/** Learning mode: the live predictors. Frozen: stored events replayed once, on first use. */
function learnedPredictor(method: OnlineMethod): OnlinePredictor {
  if (LEARNING) return predictors[method];
  if (!frozenPredictors) {
    frozenPredictors = makePredictors();
    for (const pv of pageViewsFromRows(readRows(DATA_DIR, SITE))) {
      for (const m of ONLINE_METHODS) frozenPredictors[m].add(pv);
    }
  }
  return frozenPredictors[method];
}

/** Rebuild the counter and graph mappers from the counts. Returns the methods whose rules changed. */
async function rebuild(): Promise<OnlineMethod[]> {
  pageViews.closeIdle(Date.now(), SESSION_IDLE_MS);
  const changed: OnlineMethod[] = [];
  const linksDirty = links.dirty;
  links.dirty = false;
  const table = links.table(linkOptions());
  for (const method of ONLINE_METHODS) {
    const predictor = predictors[method];
    if (!predictor.dirty && !linksDirty) continue;
    predictor.dirty = false;
    const previous = mappers.get(method);
    const next = compileMapper(predictor.table(), { version: (previous?.version ?? 0) + 1, links: table }, mapperOptions());
    if (sameRules(previous, next)) continue;
    mappers.set(method, next);
    changed.push(method);
    stats.rebuilds++;
    if (!freshSince) await writeMapper(mapperPath(MAPS_DIR, SITE, method), next);
    const nRules = Object.values(next.routes).reduce((sum, rules) => sum + rules.length, 0);
    const nLinkPages = Object.keys(next.links ?? {}).length;
    console.log(`[mapper] ${method} version ${next.version}: ${nRules} rules, links for ${nLinkPages} pages, from ${predictor.pageviews} page views`);
  }
  return changed;
}

/**
 * Apply what has been collected without waiting for the next rebuild. Learning
 * mode rebuilds the mappers now; frozen mode re-reads stored events for the
 * learnings page (frozen mappers never change). Page views still open wait
 * for their next navigation, since their outcome is unknown.
 */
async function flush(): Promise<{
  learning: boolean;
  /** Whether the served mapper (`PP_MAPPER`) changed. */
  mapper_changed: boolean;
  mapper_version: number | null;
  changed: OnlineMethod[];
  counted_pageviews: number;
  open_sessions: number;
}> {
  let changed: OnlineMethod[] = [];
  if (LEARNING) changed = await rebuild();
  else frozenPredictors = undefined;
  return {
    learning: LEARNING,
    mapper_changed: changed.includes(METHOD as OnlineMethod),
    mapper_version: mappers.get(METHOD)?.version ?? null,
    changed,
    counted_pageviews: learnedPredictor("counter").pageviews,
    open_sessions: LEARNING ? pageViews.openSessions : 0,
  };
}

function replayStored(): void {
  const rows = readRows(DATA_DIR, SITE);
  const bySession = new Map<string, StoredEvent[]>();
  for (const row of rows) {
    const list = bySession.get(row.sid);
    if (list) list.push(row);
    else bySession.set(row.sid, [row]);
  }
  for (const sessionRows of bySession.values()) feed(sessionRows);
  console.log(`[mapper] replayed ${rows.length} stored events from ${DATA_DIR}`);
}

/** Learn only from events after now (`on`), or go back to every stored event, and rebuild both mappers. */
async function setFresh(on: boolean): Promise<OnlineMethod[]> {
  freshSince = on ? new Date() : undefined;
  for (const method of ONLINE_METHODS) predictors[method] = makePredictor(method);
  links = new LinkCounter();
  if (!on) replayStored();
  for (const method of ONLINE_METHODS) predictors[method].dirty = true;
  console.log(on ? `[mapper] learning only from events after ${freshSince!.toISOString()}` : "[mapper] learning from every stored event");
  return rebuild();
}

if (LEARNING) {
  replayStored();
  await rebuild();
  setInterval(() => void rebuild().catch((err: unknown) => console.error("[mapper] rebuild failed", err)), REBUILD_MS).unref();
} else if (!mappers.get(METHOD)) {
  console.warn(`[mapper] no mapper at ${MAPPER_FILE}; clients will not prefetch`);
}

// --- HTTP --------------------------------------------------------------------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json",
  ".json": "application/json",
  ".css": "text/css; charset=utf-8",
};

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  const payload = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...(payload !== undefined && typeof body !== "string" ? { "Content-Type": "application/json" } : {}),
    ...headers,
  });
  res.end(payload);
}

function serveFile(res: ServerResponse, path: string, cache = "no-cache"): void {
  res.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream", "Cache-Control": cache });
  createReadStream(path).pipe(res);
}

function readBody(req: IncomingMessage, limit: number): Promise<string | "too-large"> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolveBody(tooLarge ? "too-large" : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function rateLimited(sid: string, now: number): boolean {
  const times = (recentBatches.get(sid) ?? []).filter((t) => now - t < 60_000);
  const limited = times.length >= MAX_BATCHES_PER_MINUTE;
  if (!limited) times.push(now);
  recentBatches.set(sid, times);
  return limited;
}

async function ingest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!hostAllowed(req.headers, ALLOWED_HOSTS)) {
    stats.rejected[403]!++;
    return send(res, 403, { error: "host not in PP_ALLOWED_HOSTS" });
  }
  const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
  if (type !== "text/plain" && type !== "application/json") return send(res, 415, { error: "unsupported content type" });

  const raw = await readBody(req, MAX_BODY_BYTES);
  if (raw === "too-large") {
    stats.rejected[413]!++;
    return send(res, 413, { error: `batch above ${MAX_BODY_BYTES} bytes` });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    stats.rejected[400]!++;
    return send(res, 400, { errors: ["body is not JSON"] });
  }
  const result = validateBatch(body, knownRoutes, matcher);
  if (!result.ok) {
    stats.rejected[400]!++;
    console.warn(`[ingest] 400 ${result.errors.slice(0, 5).join("; ")}`);
    return send(res, 400, { errors: result.errors });
  }
  const { batch, droppedUnknownRoute, droppedPath } = result;
  if (rateLimited(batch.sid, Date.now())) {
    stats.rejected[429]!++;
    return send(res, 429, { error: "too many batches for this session" });
  }

  const received = new Date();
  const rows = toRows(batch, deviceClass(req.headers["user-agent"]), received);
  await appendRows(DATA_DIR, rows, received);
  if (LEARNING && batch.site === SITE) {
    feed(rows);
    // With little data, each page view can change the rules; show that right away.
    if (freshSince) await rebuild();
  }

  const counts: Record<string, number> = {};
  for (const e of batch.events) {
    counts[e.type] = (counts[e.type] ?? 0) + 1;
    stats.byType[e.type] = (stats.byType[e.type] ?? 0) + 1;
  }
  stats.batches++;
  stats.events += batch.events.length;
  stats.bytes += Buffer.byteLength(raw);
  stats.droppedUnknownRoute += droppedUnknownRoute;
  stats.droppedPath += droppedPath;
  stats.sessions.add(batch.sid);
  const summary = Object.entries(counts)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  const pages = batch.events.flatMap((e) => (e.type === "pageview" ? [e.route] : []));
  console.log(
    `[ingest] ${batch.sid.slice(0, 8)} ${Buffer.byteLength(raw)}B ${summary}${pages.length ? `  pages: ${pages.join(", ")}` : ""}`,
  );
  send(res, 204);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;

  if (path === "/healthz" && req.method === "GET") {
    return send(res, 200, { status: "ok" }, { "Cache-Control": "no-store" });
  }
  if (path === "/pp/v1/config" && req.method === "GET") {
    const query = validateConfigRequest(url.searchParams.get("site"), url.searchParams.get("sid"), SITE);
    if (!query.ok) return send(res, query.status, { error: query.error });
    return send(res, 200, config(query.sid), { "Cache-Control": "public, max-age=60" });
  }
  if (path === "/pp/v1/mapper" && req.method === "GET") {
    const method = (url.searchParams.get("method") ?? METHOD) as MapperMethod;
    if (!MAPPER_METHODS.includes(method)) return send(res, 400, { error: `method must be one of ${MAPPER_METHODS.join(", ")}` });
    const mapper = mappers.get(method);
    if (!mapper) return send(res, 404, { error: `no ${method} mapper yet` });
    return send(res, 200, mapper, { "Cache-Control": LEARNING ? "no-cache" : "public, max-age=60" });
  }
  if (path === "/pp/v1/guess.js" && req.method === "GET") {
    if (url.searchParams.get("site") !== SITE) return send(res, 404, { error: "unknown site" });
    if (!guessRuntime) return send(res, 404, { error: "no Guess.js runtime; the bench generates it" });
    return send(res, 200, guessRuntime, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=60" });
  }
  if (path === "/pp/v1/events") {
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    ingest(req, res).catch((err: unknown) => {
      console.error("[ingest] failed", err);
      send(res, 500, { error: "internal" });
    });
    return;
  }
  if (path.startsWith("/pp/_debug/") && !DEBUG) return send(res, 404, { error: "not found" });
  if (path === "/pp/_debug/learnings") return serveFile(res, join(PUBLIC_DIR, "learnings.html"));
  if (path === "/pp/_debug/learnings.js") return serveFile(res, join(PUBLIC_DIR, "learnings.js"));
  if (path === "/pp/_debug/flush") {
    if (req.method !== "POST") return send(res, 405, { error: "POST only" });
    flush()
      .then((result) => send(res, 200, result))
      .catch((err: unknown) => {
        console.error("[flush] failed", err);
        send(res, 500, { error: "internal" });
      });
    return;
  }
  if (path === "/pp/_debug/fresh") {
    const state = () => ({ learning: LEARNING, fresh: freshSince !== undefined, since: freshSince?.toISOString() ?? null, min_support: freshSince ? FRESH_MIN_SUPPORT : null });
    if (req.method === "GET") return send(res, 200, state(), { "Cache-Control": "no-cache" });
    if (req.method !== "POST") return send(res, 405, { error: "GET or POST only" });
    if (!LEARNING) return send(res, 409, { error: "the server is frozen (PP_LEARNING=false)" });
    setFresh(url.searchParams.get("on") !== "0")
      .then((changed) => send(res, 200, { ...state(), changed }))
      .catch((err: unknown) => {
        console.error("[fresh] failed", err);
        send(res, 500, { error: "internal" });
      });
    return;
  }
  if (path === "/pp/_debug/learnings.json") {
    const site = url.searchParams.get("site") ?? SITE;
    if (site !== SITE) return send(res, 404, { error: `this server only learns site ${SITE}` });
    const requested = url.searchParams.get("method") ?? (METHOD === "graph" ? "graph" : "counter");
    if (requested !== "counter" && requested !== "graph") return send(res, 400, { error: "method must be counter or graph" });
    const table = learnedPredictor(requested).table();
    return send(res, 200, buildLearnings(table, { mapper: mappers.get(requested), ml: mappers.get("ml"), options: mapperOptions() }), {
      "Cache-Control": "no-cache",
    });
  }
  if (path === "/pp/_debug/stats") {
    return send(res, 200, {
      ...stats,
      sessions: stats.sessions.size,
      data_dir: DATA_DIR,
      mapper_file: MAPPER_FILE,
      mapper_version: mappers.get(METHOD)?.version ?? null,
      counted_pageviews: predictors.counter.pageviews,
      open_sessions: pageViews.openSessions,
      arms: ARMS,
    });
  }
  send(res, 404, { error: "not found" });
});

server.listen(PORT, () => {
  console.log(`[pp-server] endpoints on http://localhost:${PORT}/pp/`);
  console.log(`[pp-server] manifest ${MANIFEST_FILE}`);
  console.log(`[pp-server] experiment arms ${JSON.stringify(ARMS)}`);
  console.log(
    `[pp-server] events in ${DATA_DIR}, serving ${MAPPER_FILE}${LEARNING ? ` (counter and graph rebuilt every ${REBUILD_MS} ms)` : " (frozen)"}`,
  );
});
