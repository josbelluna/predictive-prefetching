"use client";

import { PredictivePrefetchProvider } from "pp-next";
import type { SiteConfig } from "pp-sdk";
import type { ReactNode } from "react";
import manifest from "@/manifest.json";
import { chosenMethod, onBatch, onEvent, onPrefetch, SITE } from "@/lib/store";
import { Panel } from "./panel/panel";

const telemetryOptions = { onEvent, onBatch };
const executorOptions = { onPrefetch };

/** Runs the predictor picked in the panel instead of the server's default. */
function transformConfig(config: SiteConfig | undefined): SiteConfig | undefined {
  const method = chosenMethod();
  if (!config || !method) return config;
  return { ...config, mapper_url: `/pp/v1/mapper?site=${SITE}&method=${method}&t=${Date.now()}` };
}

export function DemoProvider({ children }: { children: ReactNode }) {
  return (
    <PredictivePrefetchProvider
      site={SITE}
      manifest={manifest}
      endpoint="/pp"
      // The demo is checked end to end in a Playwright browser.
      allowAutomation
      prefetchKind="full"
      transformConfig={transformConfig}
      telemetryOptions={telemetryOptions}
      executorOptions={executorOptions}
    >
      {children}
      <Panel />
    </PredictivePrefetchProvider>
  );
}
