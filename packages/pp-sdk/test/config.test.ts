import { describe, expect, test } from "vitest";
import { isSiteConfig } from "../src/telemetry/config";

const valid = {
  arm: "graph",
  learning_enabled: true,
  mode: "mapper",
  telemetry_sample_rate: 0.25,
  mapper_url: "/pp/v1/mapper?site=demo&method=graph&v=2",
};

describe("isSiteConfig", () => {
  test("accepts every experiment arm", () => {
    for (const arm of ["off", "stock", "counter", "graph", "ml", "guessjs", "speculation"]) {
      expect(isSiteConfig({ ...valid, arm })).toBe(true);
    }
  });

  test.each([
    ["a missing arm", (({ arm: _, ...config }) => config)(valid)],
    ["an unknown arm", { ...valid, arm: "random" }],
    ["an unknown mode", { ...valid, mode: "stock" }],
    ["a sample rate below zero", { ...valid, telemetry_sample_rate: -0.1 }],
    ["a sample rate above one", { ...valid, telemetry_sample_rate: 1.1 }],
    ["a non-finite sample rate", { ...valid, telemetry_sample_rate: Number.NaN }],
  ])("rejects %s", (_, config) => {
    expect(isSiteConfig(config)).toBe(false);
  });
});
