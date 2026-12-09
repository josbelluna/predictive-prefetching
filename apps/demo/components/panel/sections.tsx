import { matchingRules, type Executor, type ExecutorPage, type Mapper, type MapperRule, type RouteMatcher, type SiteConfig, type Telemetry, type TelemetryEvent } from "pp-sdk";
import { conditionKey, offReason, pct, targetSet, targetState, VIA_TEXT, type TargetStatus } from "@/lib/panel-logic";
import { state } from "@/lib/store";
import { Code, FromText, RoutePath, WhenText, WhyText } from "./text";

export interface FreshState {
  learning: boolean;
  fresh: boolean;
  since: string | null;
  min_support: number | null;
}

export function StatusLine({ executor, activeMethod }: { executor: Executor; activeMethod: string }) {
  const mapper = executor.mapper;
  if (executor.mode === "off") return <span className="pill off">off</span>;
  if (!mapper) return <span className="pill off">no {activeMethod} rules yet</span>;
  return (
    <>
      <span className="pill on">on</span> <span className="muted">{mapper.pageviews.toLocaleString()} page views</span>
    </>
  );
}

/** Which predictor prefetches; switching reloads the page with the other mapper. */
export function MethodSwitch({ activeMethod, onChoose }: { activeMethod: string; onChoose: (method: "counter" | "graph") => void }) {
  return (
    <div className="switch">
      Prefetch with
      {(["counter", "graph"] as const).map((m) => (
        <button key={m} type="button" className={m === activeMethod ? "active" : ""} onClick={() => m !== activeMethod && onChoose(m)}>
          {m}
        </button>
      ))}
    </div>
  );
}

/** Which data the rules come from, and the button that switches it. */
export function DataLine({ fresh, onSwitch }: { fresh: FreshState | undefined; onSwitch: (on: "0" | "1") => void }) {
  if (!fresh?.learning) return null;
  if (!fresh.fresh) {
    return (
      <div className="data">
        Rules from all stored data{" "}
        <button type="button" onClick={() => onSwitch("1")}>
          Use new data only
        </button>
      </div>
    );
  }
  const since = fresh.since ? new Date(fresh.since).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
  return (
    <div className="data fresh">
      New data only, since {since}; a rule needs {fresh.min_support} page views{" "}
      <button type="button" onClick={() => onSwitch("0")}>
        Use all data
      </button>
    </div>
  );
}

export function WhereLine({ page, pathname }: { page: ExecutorPage | undefined; pathname: string }) {
  return (
    <p>
      <Code>{page?.route ?? pathname}</Code>
      {page?.history.length ? (
        <span className="muted">
          {" "}
          after <RoutePath routes={page.history} />
        </span>
      ) : null}
    </p>
  );
}

/** What this page prefetched, and why; nothing about rules that have not fired. */
export function PrefetchedSection({ executor, page }: { executor: Executor; page: ExecutorPage | undefined }) {
  const mapper = executor.mapper;
  if (executor.mode !== "mapper" || !mapper) return null;
  if (!page?.route) return <section className="muted">Page not in the route manifest: nothing predicted.</section>;
  const done = state.prefetchLog.filter((p) => p.pageSeq === state.pageSeq).reverse();
  if (done.length === 0) {
    const text = page.rules.some((r) => r.prefetch.length)
      ? "Nothing prefetched yet on this page."
      : `Nothing to prefetch: no next page reaches ${pct(mapper.threshold)} of visitors here.`;
    return <section className="muted">{text}</section>;
  }
  return (
    <section>
      <h3>Prefetched here</h3>
      <ul className="prefetched">
        {done.map((p, i) => (
          <li key={i}>
            <span className="icon">✓</span>
            <Code>{p.pathname}</Code>
            <div className="why">
              <WhyText entry={p} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TargetLine({ status }: { status: TargetStatus }) {
  switch (status.kind) {
    case "done":
      return (
        <>
          prefetched <Code>{status.entry.pathname}</Code>
          {status.entry.via ? ` from ${VIA_TEXT[status.entry.via]}` : ""}
        </>
      );
    case "earlier":
      return <>prefetched earlier</>;
    case "wait":
      return <>{status.why}</>;
    case "no-url":
      return <>no URL for it here</>;
    default:
      return <>page limit reached</>;
  }
}

const ICON: Record<TargetStatus["kind"], { icon: string; cls: string }> = {
  done: { icon: "✓", cls: "done" },
  earlier: { icon: "✓", cls: "done" },
  wait: { icon: "…", cls: "wait" },
  "no-url": { icon: "–", cls: "skip" },
  limit: { icon: "–", cls: "skip" },
};

/** The other predictor's choice for a condition, in one line. */
function OtherLine({ mapper, rule, same }: { mapper: Mapper; rule: MapperRule | undefined; same: boolean }) {
  const what = !rule ? "nothing" : rule.prefetch.length === 0 ? "off" : null;
  return (
    <div className={`other ${same ? "same" : "diff"}`}>
      {mapper.method}:{" "}
      {what ??
        rule!.prefetch.map((t, i) => (
          <span key={t.route}>
            {i > 0 && ", "}
            <Code>{t.route}</Code> {pct(t.p)}
          </span>
        ))}
      <FromText rule={rule} /> <span className="tag">{same ? "same" : "differs"}</span>
    </div>
  );
}

/**
 * One block per condition that either predictor has a rule for on this page:
 * the running predictor's targets with what happened to each, then the other
 * predictor's choice for the same moment.
 */
export function PlanSection({
  executor,
  page,
  otherMapper,
  matcher,
}: {
  executor: Executor;
  page: ExecutorPage | undefined;
  otherMapper: Mapper | undefined;
  matcher: RouteMatcher;
}) {
  const mapper = executor.mapper;
  if (executor.mode !== "mapper" || !mapper || !page?.route) return null;
  const mine = page.rules;
  const theirs = otherMapper ? matchingRules(otherMapper.routes[page.route] ?? [], page.history) : [];
  const keys = [...new Set([...mine, ...theirs].map((r) => conditionKey(r.when)))];
  if (keys.length === 0) return null;
  let differ = 0;
  const rows = keys.map((key) => {
    const a = mine.find((r) => conditionKey(r.when) === key);
    const b = theirs.find((r) => conditionKey(r.when) === key);
    const same = targetSet(a) === targetSet(b);
    if (!same) differ++;
    const rule = (a ?? b)!;
    return (
      <li key={key}>
        <WhenText when={rule.when} />
        <FromText rule={a} />
        {!a ? (
          <span className="target skip">
            <span className="icon">–</span>nothing
          </span>
        ) : a.prefetch.length === 0 ? (
          <span className="target skip">
            <span className="icon">–</span>off, {offReason(a, page.rules, mapper.routes[page.route!] ?? [])}
          </span>
        ) : (
          a.prefetch.map((t) => {
            const status = targetState(a, t, state, matcher);
            const { icon, cls } = ICON[status.kind];
            return (
              <span key={t.route} className={`target ${cls}`}>
                <span className="icon">{icon}</span>
                <Code>{t.route}</Code> {pct(t.p)}{" "}
                <span className="state">
                  <TargetLine status={status} />
                </span>
              </span>
            );
          })
        )}
        {otherMapper && <OtherLine mapper={otherMapper} rule={b} same={same} />}
      </li>
    );
  });
  return (
    <details>
      <summary>All rules for this page ({keys.length})</summary>
      {otherMapper && (
        <div className="muted">
          {mapper.method} vs {otherMapper.method} here: {differ ? `${differ} of ${keys.length} rules differ` : "identical"}
        </div>
      )}
      <ul className="plans">{rows}</ul>
    </details>
  );
}

const TRIGGER_TEXT: Record<string, string> = { click: "click", key: "key press", form: "form", back: "back", programmatic: "button" };

/** Last click and the visit's totals, on one line each. */
export function ResultSection({ siteConfig, fresh }: { siteConfig: SiteConfig | undefined; fresh: FreshState | undefined }) {
  const lines = [];
  const nav = state.lastNavigation;
  if (nav) {
    const ms = nav.latency_ms == null ? "" : `, ${nav.latency_ms} ms`;
    lines.push(
      <div key="nav">
        Last {TRIGGER_TEXT[nav.trigger] ?? nav.trigger} <Code>{nav.to_route}</Code>:{" "}
        {nav.was_prefetched ? <span className="good">prefetched{ms}</span> : <span className="bad">not prefetched{ms}</span>}
      </div>,
    );
  }
  if (state.prefetchLog.length) {
    lines.push(
      <div key="visit">
        This visit: {state.prefetchLog.length} prefetched, {state.prefetchLog.filter((p) => p.used).length} used
      </div>,
    );
  }
  if (siteConfig) {
    const views = state.counts.pageview ?? 0;
    const counted = `${views} page view${views === 1 ? "" : "s"}, each counted when you leave it`;
    lines.push(
      <div key="learning">
        <span className="muted">
          {!siteConfig.learning_enabled
            ? "Not learning: the server serves frozen rules."
            : fresh?.fresh
              ? `Learning from this visit: ${counted}. Rules rebuild as events arrive; reload to use them.`
              : `Learning from this visit: ${counted}. Rebuild, then reload, to use them.`}
        </span>
      </div>,
    );
  }
  return lines.length ? <section>{lines}</section> : null;
}

function describe(e: TelemetryEvent): string {
  switch (e.type) {
    case "pageview":
      return `${e.route} (${e.nav_type})`;
    case "navigation":
      return `→ ${e.to_route}${e.requested_route ? ` (asked for ${e.requested_route})` : ""} ${e.trigger}${e.hard ? " hard" : ""} ${e.latency_ms ?? "?"} ms${e.was_prefetched ? " prefetched" : ""}`;
    case "scroll":
      return `${e.depth_pct}%`;
    case "hover":
      return `${e.target_route} ${e.dwell_ms} ms`;
    case "area":
      return `${e.group} ${e.dwell_ms} ms`;
    case "form":
      return e.form;
    case "prefetch":
      return `${e.target_route} (${e.rule}${e.via ? ` via ${e.via}` : ""}, p ${e.p})`;
    default:
      return "";
  }
}

export function TechnicalDetails({ telemetry, executor }: { telemetry: Telemetry; executor: Executor }) {
  const mapper = executor.mapper;
  return (
    <details>
      <summary>Technical details</summary>
      <div>session {telemetry.sid ?? "-"}</div>
      <div>
        mode {executor.mode}
        {mapper ? ` · ${mapper.method} mapper v${mapper.version}` : ""}
      </div>
      <div>
        {state.batches.count} batches sent ({state.batches.beacons} by beacon), {(state.batches.bytes / 1024).toFixed(1)} KB
      </div>
      <div>
        {Object.entries(state.counts)
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")}
      </div>
      <button type="button" onClick={() => telemetry.flush()}>
        Send buffered events now
      </button>
      <ol className="events">
        {state.recent.map((e, i) => (
          <li key={i}>
            <b>{e.type}</b> {describe(e)}
          </li>
        ))}
      </ol>
    </details>
  );
}
