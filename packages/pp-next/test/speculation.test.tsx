import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SpeculationRules, speculationRules } from "../src/speculation";

const rulesScript = () => document.head.querySelector<HTMLScriptElement>('script[type="speculationrules"]');

function setSupport(supported: boolean | undefined): void {
  Object.defineProperty(HTMLScriptElement, "supports", {
    configurable: true,
    value: supported === undefined ? undefined : (type: string) => supported && type === "speculationrules",
  });
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLScriptElement, "supports");
});

describe("SpeculationRules", () => {
  it("prefetches same-site links at moderate eagerness, except the SDK endpoint", () => {
    expect(speculationRules("/base", "/base/pp")).toEqual({
      prefetch: [
        {
          source: "document",
          where: { and: [{ href_matches: "/base/*" }, { not: { href_matches: "/base/pp/*" } }] },
          eagerness: "moderate",
        },
      ],
    });
  });

  it("adds the rules while mounted and removes them after", () => {
    setSupport(true);
    const view = render(<SpeculationRules endpoint="/pp" />);
    expect(JSON.parse(rulesScript()!.textContent!)).toEqual(speculationRules("", "/pp"));
    view.unmount();
    expect(rulesScript()).toBeNull();
  });

  it.each([false, undefined])("does nothing where the browser does not support them (%s)", (supported) => {
    setSupport(supported);
    render(<SpeculationRules />);
    expect(rulesScript()).toBeNull();
  });
});
