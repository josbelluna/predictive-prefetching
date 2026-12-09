export { createTelemetry, type Telemetry, type TelemetryOptions } from "./telemetry/telemetry";
export { createExecutor, type Executor, type ExecutorOptions, type ExecutorPage, type ResolveContext } from "./executor/executor";
export { matchingRules } from "./executor/history";
export type { PrefetchReport } from "./telemetry/collectors/prefetch";
export {
  compileManifest,
  fillTemplate,
  normalizePathname,
  templateParams,
  type MatcherOptions,
  type RouteManifest,
  type RouteMatcher,
} from "./telemetry/manifest";
export { DEFAULT_LIMITS, type TelemetryLimits } from "./telemetry/limits";
export type { Transport, SendMode, SendResult } from "./telemetry/transport";
export type { PackedBatch } from "./telemetry/batcher";
export { scrollDepthPct } from "./telemetry/quantize";
export * from "./telemetry/schema";
export { GROUP_ID_PATTERN, LinkGroups, groupId, type LinkGroup } from "./telemetry/groups";
export { FORM_SLUG_PATTERN, formId } from "./telemetry/forms";
export {
  AREA_MIN_MS,
  DWELL_THRESHOLDS_MS,
  HOVER_MIN_MS,
  LEGACY_COUNTER_METHOD,
  MAPPER_METHODS,
  MAX_HISTORY,
  SCROLL_THRESHOLDS,
  conditionKind,
  isIntentKind,
  isMapper,
  type ConditionKind,
  type Mapper,
  type MapperCondition,
  type MapperLinks,
  type MapperMethod,
  type MapperRule,
  type MapperTarget,
} from "./mapper";
