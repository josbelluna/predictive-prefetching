import { describe, expect, test } from "vitest";
import { assignArm, configForArm, isSessionId, parseArms, validateConfigRequest } from "../src/arms";

const sid = "4f0e8a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b";

describe("parseArms", () => {
  test("parses ordered positive integer and decimal weights", () => {
    expect(parseArms("off:1,stock:2.5,counter:3,graph:4,ml:5")).toEqual([
      { arm: "off", weight: 1 },
      { arm: "stock", weight: 2.5 },
      { arm: "counter", weight: 3 },
      { arm: "graph", weight: 4 },
      { arm: "ml", weight: 5 },
    ]);
  });

  test("accepts the guessjs and speculation baselines", () => {
    expect(parseArms("guessjs:1,speculation:0.5")).toEqual([
      { arm: "guessjs", weight: 1 },
      { arm: "speculation", weight: 0.5 },
    ]);
  });

  test.each([
    "",
    "counter",
    "counter:",
    "counter:0",
    "counter:-1",
    "counter:NaN",
    "counter:1e2",
    "counter: 1",
    "counter:1 ",
    "unknown:1",
    "counter:1,counter:2",
    "counter:1,",
    `counter:${Number.MAX_VALUE},graph:${Number.MAX_VALUE}`,
  ])("rejects invalid value %j", (value) => {
    expect(() => parseArms(value)).toThrow();
  });
});

describe("assignArm", () => {
  test("is deterministic for a session and configured weights", () => {
    const arms = parseArms("off:1,stock:1,counter:1,graph:1,ml:1");
    expect(assignArm(sid, arms)).toBe("stock");
    expect(assignArm(sid, arms)).toBe(assignArm(sid, arms));
  });

  test("always assigns the only configured arm", () => {
    expect(assignArm(sid, parseArms("ml:0.25"))).toBe("ml");
  });
});

describe("configForArm", () => {
  const base = {
    configuredMode: "mapper" as const,
    learningEnabled: true,
    sampleRate: 0.1,
    site: "docs shop",
    mapperVersions: { counter: 3, graph: 7 },
  };

  test.each(["off", "stock", "speculation"] as const)("%s keeps telemetry config but turns the executor off", (arm) => {
    expect(configForArm({ ...base, arm })).toEqual({
      arm,
      learning_enabled: true,
      mode: "off",
      telemetry_sample_rate: 0.1,
      mapper_url: null,
    });
  });

  test("returns an arm-specific mapper URL when that mapper exists", () => {
    expect(configForArm({ ...base, arm: "graph" })).toMatchObject({
      arm: "graph",
      mode: "mapper",
      mapper_url: "/pp/v1/mapper?site=docs%20shop&method=graph&v=7",
    });
  });

  test("keeps mapper mode but returns no URL when that mapper does not exist", () => {
    expect(configForArm({ ...base, arm: "ml" })).toMatchObject({ arm: "ml", mode: "mapper", mapper_url: null });
  });

  test("PP_MODE=off overrides mapper arms", () => {
    expect(configForArm({ ...base, arm: "counter", configuredMode: "off" })).toMatchObject({
      arm: "counter",
      mode: "off",
      mapper_url: null,
    });
  });
});

test("session IDs must be UUIDs", () => {
  expect(isSessionId(sid)).toBe(true);
  expect(isSessionId(null)).toBe(false);
  expect(isSessionId("session-1")).toBe(false);
});

describe("validateConfigRequest", () => {
  test("accepts the configured site and a UUID session", () => {
    expect(validateConfigRequest("demo", sid, "demo")).toEqual({ ok: true, sid });
  });

  test.each([
    [null, sid, 400],
    ["", sid, 400],
    ["x".repeat(65), sid, 400],
    ["other", sid, 404],
    ["demo", null, 400],
    ["demo", "session-1", 400],
  ] as const)("rejects site %j and sid %j", (site, sessionId, status) => {
    expect(validateConfigRequest(site, sessionId, "demo")).toMatchObject({ ok: false, status });
  });
});
