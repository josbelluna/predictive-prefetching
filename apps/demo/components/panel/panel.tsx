"use client";

import { usePathname } from "next/navigation";
import { usePredictivePrefetchRuntime } from "pp-next";
import { compileManifest, isMapper, type Mapper, type SiteConfig } from "pp-sdk";
import { useEffect, useMemo, useReducer, useState, useSyncExternalStore } from "react";
import manifest from "@/manifest.json";
import { chooseMethod, chosenMethod, getVersion, onPageView, SITE, subscribe } from "@/lib/store";
import { DataLine, MethodSwitch, PlanSection, PrefetchedSection, ResultSection, StatusLine, TechnicalDetails, WhereLine, type FreshState } from "./sections";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function servedMethod(config: SiteConfig | undefined): string | null {
  return config?.mapper_url ? new URL(config.mapper_url, location.href).searchParams.get("method") : null;
}

/** The corner panel: what this page prefetches and why, and how the last click went. */
export function Panel() {
  const runtime = usePredictivePrefetchRuntime();
  const pathname = usePathname();
  const matcher = useMemo(() => compileManifest(manifest), []);
  useSyncExternalStore(subscribe, getVersion, () => 0);
  // Scroll and dwell countdowns change without any SDK event.
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [siteConfig, setSiteConfig] = useState<SiteConfig>();
  const [fresh, setFresh] = useState<FreshState>();
  const [otherMapper, setOtherMapper] = useState<Mapper>();
  const [note, setNote] = useState("");
  const [otherVersion, reloadOther] = useReducer((n: number) => n + 1, 0);

  const activeMethod = chosenMethod() ?? servedMethod(siteConfig) ?? "counter";

  useEffect(() => {
    onPageView(pathname);
  }, [pathname]);

  useEffect(() => {
    const interval = setInterval(tick, 1000);
    window.addEventListener("scroll", tick, { passive: true });
    return () => {
      clearInterval(interval);
      window.removeEventListener("scroll", tick);
    };
  }, []);

  useEffect(() => {
    fetch("/pp/_debug/fresh")
      .then((r) => (r.ok ? (r.json() as Promise<FreshState>) : undefined))
      .then(setFresh)
      .catch(() => setFresh(undefined));
  }, []);

  useEffect(() => {
    if (!runtime) return;
    let active = true;
    void runtime.telemetry.config.then((config) => {
      if (active) setSiteConfig(config);
    });
    return () => {
      active = false;
    };
  }, [runtime]);

  useEffect(() => {
    if (!siteConfig) return;
    let active = true;
    const other = activeMethod === "graph" ? "counter" : "graph";
    fetch(`/pp/v1/mapper?site=${SITE}&method=${other}&t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((body: unknown) => {
        if (active) setOtherMapper(isMapper(body) ? body : undefined);
      })
      .catch(() => {
        if (active) setOtherMapper(undefined);
      });
    return () => {
      active = false;
    };
  }, [siteConfig, activeMethod, otherVersion]);

  /** Upload buffered events, then have the server rebuild the mapper now. */
  async function rebuild() {
    runtime?.telemetry.flush();
    setNote("sending events…");
    await delay(500);
    const res = await fetch("/pp/_debug/flush", { method: "POST" });
    const r = res.ok ? ((await res.json()) as { learning: boolean; changed: string[] }) : null;
    setNote(
      !r
        ? `rebuild failed (${res.status})`
        : !r.learning
          ? "server is frozen: rules do not change"
          : r.changed.length
            ? `new ${r.changed.join(" and ")} rules: reload to use them`
            : "no rule changes",
    );
    reloadOther();
  }

  /** Have the server learn only from new data ("1") or from all of it ("0"), then reload to get its rules. */
  async function switchData(on: "0" | "1") {
    runtime?.telemetry.flush();
    await delay(300);
    const res = await fetch(`/pp/_debug/fresh?on=${on}`, { method: "POST" });
    if (!res.ok) return setNote(`switch failed (${res.status})`);
    location.reload();
  }

  if (!runtime) {
    return (
      <aside id="pp-panel" aria-live="off">
        <h2>
          Prefetcher <span className="pill off">starting</span>
        </h2>
      </aside>
    );
  }

  const { telemetry, executor } = runtime;
  const page = executor.page;
  const learnings = `/pp/_debug/learnings?method=${activeMethod}${page?.route ? `#${encodeURIComponent(page.route)}` : ""}`;

  return (
    <aside id="pp-panel" aria-live="off">
      <h2>
        Prefetcher <StatusLine executor={executor} activeMethod={activeMethod} />
      </h2>
      <MethodSwitch activeMethod={activeMethod} onChoose={chooseMethod} />
      <DataLine fresh={fresh} onSwitch={(on) => void switchData(on)} />
      <WhereLine page={page} pathname={pathname} />
      <PrefetchedSection executor={executor} page={page} />
      <ResultSection siteConfig={siteConfig} fresh={fresh} />
      <PlanSection executor={executor} page={page} otherMapper={otherMapper} matcher={matcher} />
      <div className="actions">
        <button type="button" onClick={() => void rebuild()}>
          Rebuild rules
        </button>{" "}
        <a href={learnings}>why?</a>
        {note && <div className="muted">{note}</div>}
      </div>
      <TechnicalDetails telemetry={telemetry} executor={executor} />
    </aside>
  );
}
