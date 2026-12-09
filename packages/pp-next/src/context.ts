"use client";

import { createContext, useContext } from "react";
import type { Executor, ExperimentArm, Telemetry } from "pp-sdk";

export const ExperimentArmContext = createContext<ExperimentArm | undefined>(undefined);

/** The experiment arm after the SDK config has resolved. */
export function useExperimentArm(): ExperimentArm | undefined {
  return useContext(ExperimentArmContext);
}

/** The live SDK parts, while the provider is running. */
export interface PredictivePrefetchRuntime {
  telemetry: Telemetry;
  executor: Executor;
}

export const PredictivePrefetchRuntimeContext = createContext<PredictivePrefetchRuntime | undefined>(undefined);

/** The running telemetry and executor (debugging, demos); `undefined` while disabled or starting. */
export function usePredictivePrefetchRuntime(): PredictivePrefetchRuntime | undefined {
  return useContext(PredictivePrefetchRuntimeContext);
}
