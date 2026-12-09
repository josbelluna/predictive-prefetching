import { EXPERIMENT_ARMS, type ExperimentArm, type MapperMethod, type Mode, type SiteConfig } from "pp-sdk";

export { EXPERIMENT_ARMS };

export interface WeightedArm {
  arm: ExperimentArm;
  weight: number;
}

const ARM_ENTRY = new RegExp(`^(${EXPERIMENT_ARMS.join("|")}):((?:0|[1-9]\\d*)(?:\\.\\d+)?)$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parse `PP_ARMS` without silently accepting misspellings, duplicates, or unusable weights. */
export function parseArms(value: string): WeightedArm[] {
  if (value.length === 0) throw new Error("PP_ARMS must not be empty");
  const seen = new Set<ExperimentArm>();
  const arms = value.split(",").map((entry) => {
    const match = ARM_ENTRY.exec(entry);
    if (!match) throw new Error(`invalid PP_ARMS entry ${JSON.stringify(entry)}; expected <arm>:<positive weight>`);
    const arm = match[1] as ExperimentArm;
    const weight = Number(match[2]);
    if (!(weight > 0) || !Number.isFinite(weight)) {
      throw new Error(`PP_ARMS weight for ${arm} must be positive and finite`);
    }
    if (seen.has(arm)) throw new Error(`PP_ARMS contains duplicate arm ${arm}`);
    seen.add(arm);
    return { arm, weight };
  });
  const total = arms.reduce((sum, { weight }) => sum + weight, 0);
  if (!Number.isFinite(total)) throw new Error("PP_ARMS weights must have a finite total");
  return arms;
}

export function isSessionId(value: string | null): value is string {
  return value !== null && UUID.test(value);
}

export type ConfigRequestValidation =
  | { ok: true; sid: string }
  | { ok: false; status: 400 | 404; error: string };

export function validateConfigRequest(
  site: string | null,
  sid: string | null,
  expectedSite: string,
): ConfigRequestValidation {
  if (site === null || site.length === 0 || site.length > 64) {
    return { ok: false, status: 400, error: "site must be a short string" };
  }
  if (site !== expectedSite) return { ok: false, status: 404, error: `unknown site ${site}` };
  if (!isSessionId(sid)) return { ok: false, status: 400, error: "sid must be a UUID" };
  return { ok: true, sid };
}

/** Stable FNV-1a assignment. Adding traffic does not change a session's arm while weights stay fixed. */
export function assignArm(sid: string, arms: readonly WeightedArm[]): ExperimentArm {
  if (arms.length === 0) throw new Error("at least one experiment arm is required");
  const total = arms.reduce((sum, { weight }) => sum + weight, 0);
  if (!(total > 0) || !Number.isFinite(total)) throw new Error("experiment arm weights must have a positive finite total");

  let hash = 0x811c9dc5;
  for (let i = 0; i < sid.length; i++) {
    hash ^= sid.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  let point = ((hash >>> 0) / 0x1_0000_0000) * total;
  for (const { arm, weight } of arms) {
    if (point < weight) return arm;
    point -= weight;
  }
  return arms[arms.length - 1]!.arm;
}

export interface ArmConfigOptions {
  arm: ExperimentArm;
  configuredMode: Mode;
  learningEnabled: boolean;
  sampleRate: number;
  site: string;
  mapperVersions: Readonly<Partial<Record<MapperMethod, number>>>;
}

/** Build the public config while keeping telemetry enabled independently of executor mode. */
export function configForArm(options: ArmConfigOptions): SiteConfig {
  const method = mapperMethod(options.arm);
  const version = method === undefined ? undefined : options.mapperVersions[method];
  const mode: Mode = options.configuredMode === "off" || method === undefined ? "off" : "mapper";
  return {
    arm: options.arm,
    learning_enabled: options.learningEnabled,
    mode,
    telemetry_sample_rate: options.sampleRate,
    mapper_url:
      mode === "mapper" && method !== undefined && version !== undefined
        ? `/pp/v1/mapper?site=${encodeURIComponent(options.site)}&method=${method}&v=${version}`
        : null,
  };
}

function mapperMethod(arm: ExperimentArm): MapperMethod | undefined {
  return arm === "counter" || arm === "graph" || arm === "ml" ? arm : undefined;
}
