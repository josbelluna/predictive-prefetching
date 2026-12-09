"use client";

import { usePathname, useRouter } from "next/navigation";
import {
  createExecutor,
  createTelemetry,
  type ExecutorOptions,
  type ExperimentArm,
  type RouteManifest,
  type SiteConfig,
  type TelemetryOptions,
} from "pp-sdk";
import type { PrefetchOptions } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ExperimentArmContext,
  PredictivePrefetchRuntimeContext,
  useExperimentArm,
  usePredictivePrefetchRuntime,
  type PredictivePrefetchRuntime,
} from "./context";

import { GuessJs } from "./guessjs";
import { SpeculationRules, speculationRules } from "./speculation";

export { ExperimentArmContext, PredictivePrefetchRuntimeContext, useExperimentArm, usePredictivePrefetchRuntime };
export { GuessJs, SpeculationRules, speculationRules };
export type { PredictivePrefetchRuntime };

export interface PredictivePrefetchProviderProps {
  children: ReactNode;
  site: string;
  manifest: RouteManifest;
  /** Start predictive prefetching. Disabled providers expose the stock arm and leave Next.js behavior unchanged. */
  enabled?: boolean;
  endpoint?: string;
  basePath?: string;
  resolve?: ExecutorOptions["resolve"];
  allowAutomation?: boolean;
  /** Return `true` to allow startup. Rejections, exceptions, and `false` keep the SDK stopped. */
  consent?: () => boolean | Promise<boolean>;
  /** Adjust the config the executor uses (for example, to pick a mapper); telemetry keeps the original. */
  transformConfig?: (config: SiteConfig | undefined) => SiteConfig | undefined;
  /** `full` prefetches the whole page, including dynamic data; `auto` (default) follows Next.js `router.prefetch`. */
  prefetchKind?: "auto" | "full";
  telemetryOptions?: Omit<TelemetryOptions, "site" | "manifest" | "endpoint" | "basePath" | "allowAutomation">;
  executorOptions?: Omit<ExecutorOptions, "manifest" | "prefetch" | "telemetry" | "basePath" | "resolve">;
}

type Runtime = PredictivePrefetchRuntime;

function RouteChangeNotifier({ runtimeRef }: { runtimeRef: RefObject<Runtime | undefined> }) {
  const pathname = usePathname();
  const popped = useRef(false);

  useEffect(() => {
    const onPopState = () => {
      popped.current = true;
    };
    // The App Router traverses history through the Navigation API where it exists, rendering the new
    // pathname before `popstate` fires, so a `traverse` navigation is the earliest sign of back or forward.
    const onNavigate = (event: Event) => {
      if ((event as Event & { navigationType?: string }).navigationType === "traverse") popped.current = true;
    };
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    window.addEventListener("popstate", onPopState);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      window.removeEventListener("popstate", onPopState);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, []);

  useEffect(() => {
    const navType = popped.current ? "pop" : "push";
    popped.current = false;
    const runtime = runtimeRef.current;
    if (!runtime || !pathname) return;
    runtime.telemetry.notifyRouteChange(pathname, { navType });
    runtime.executor.notifyRouteChange(pathname);
  }, [pathname, runtimeRef]);

  return null;
}

/**
 * Owns one SDK runtime per mounted lifecycle and reports App Router pathname
 * changes after they render.
 */
export function PredictivePrefetchProvider({
  children,
  site,
  manifest,
  enabled = true,
  endpoint,
  basePath,
  resolve,
  allowAutomation,
  consent,
  transformConfig,
  prefetchKind,
  telemetryOptions,
  executorOptions,
}: PredictivePrefetchProviderProps) {
  const router = useRouter();
  const runtimeRef = useRef<Runtime | undefined>(undefined);
  const [arm, setArm] = useState<ExperimentArm>();
  const [liveRuntime, setLiveRuntime] = useState<Runtime>();
  const prefetch = useCallback(
    (href: string) => (prefetchKind === "full" ? router.prefetch(href, { kind: "full" as PrefetchOptions["kind"] }) : router.prefetch(href)),
    [router, prefetchKind],
  );

  useEffect(() => {
    let active = true;
    let runtime: Runtime | undefined;
    setArm(undefined);
    setLiveRuntime(undefined);
    if (!enabled) return;

    const start = async () => {
      let allowed = true;
      try {
        allowed = (await consent?.()) ?? true;
      } catch {
        allowed = false;
      }
      if (!active || !allowed) return;

      const telemetry = createTelemetry({
        ...telemetryOptions,
        site,
        manifest,
        ...(endpoint === undefined ? {} : { endpoint }),
        ...(basePath === undefined ? {} : { basePath }),
        ...(allowAutomation === undefined ? {} : { allowAutomation }),
      });
      const executor = createExecutor({
        ...executorOptions,
        manifest,
        prefetch,
        telemetry,
        ...(transformConfig === undefined ? {} : { config: telemetry.config.then(transformConfig) }),
        ...(basePath === undefined ? {} : { basePath }),
        ...(resolve === undefined ? {} : { resolve }),
      });
      runtime = { telemetry, executor };
      runtimeRef.current = runtime;
      setLiveRuntime(runtime);
      telemetry.start();
      executor.start();
      const config = await telemetry.config;
      if (active && runtimeRef.current === runtime) setArm(config?.arm);
    };

    void start();
    return () => {
      active = false;
      if (runtimeRef.current === runtime) runtimeRef.current = undefined;
      runtime?.executor.stop();
      runtime?.telemetry.stop();
    };
  }, [
    site,
    manifest,
    enabled,
    endpoint,
    basePath,
    resolve,
    allowAutomation,
    consent,
    transformConfig,
    prefetch,
    telemetryOptions,
    executorOptions,
  ]);

  return (
    <ExperimentArmContext.Provider value={enabled ? arm : "stock"}>
      <PredictivePrefetchRuntimeContext.Provider value={enabled ? liveRuntime : undefined}>
        {children}
        {enabled && arm === "speculation" ? <SpeculationRules basePath={basePath ?? ""} endpoint={(endpoint ?? "/pp").replace(/\/$/, "")} /> : null}
        {enabled && arm === "guessjs" ? <GuessJs site={site} endpoint={(endpoint ?? "/pp").replace(/\/$/, "")} prefetch={prefetch} /> : null}
        <Suspense fallback={null}>
          <RouteChangeNotifier runtimeRef={runtimeRef} />
        </Suspense>
      </PredictivePrefetchRuntimeContext.Provider>
    </ExperimentArmContext.Provider>
  );
}
