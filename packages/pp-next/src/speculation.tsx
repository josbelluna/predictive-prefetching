"use client";

import { useEffect } from "react";

/**
 * Document rules for the `speculation` arm: the browser prefetches a
 * same-site link once the pointer rests on it (`moderate`, about 200 ms on
 * desktop) or on pointer down (mobile), as Chrome's Speculation Rules API
 * defines. The SDK's own endpoint is never speculated.
 */
export function speculationRules(basePath = "", endpoint = "/pp"): object {
  return {
    prefetch: [
      {
        source: "document",
        where: { and: [{ href_matches: `${basePath}/*` }, { not: { href_matches: `${endpoint}/*` } }] },
        eagerness: "moderate",
      },
    ],
  };
}

/** Adds the rules while mounted, in browsers that support them. */
export function SpeculationRules({ basePath, endpoint }: { basePath?: string; endpoint?: string }) {
  useEffect(() => {
    const supports = (HTMLScriptElement as unknown as { supports?: (type: string) => boolean }).supports;
    if (!supports?.("speculationrules")) return;
    const script = document.createElement("script");
    script.type = "speculationrules";
    script.textContent = JSON.stringify(speculationRules(basePath, endpoint));
    document.head.appendChild(script);
    return () => script.remove();
  }, [basePath, endpoint]);
  return null;
}
