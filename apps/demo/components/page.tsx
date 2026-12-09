import type { ReactNode } from "react";
import { filler } from "@/lib/content";

/**
 * The sidebar and main column of one page. `ready` changes on every page view,
 * which is what the telemetry's `data-pp-ready` marker watches for.
 */
export function Page({ ready, sidebar, children }: { ready: string; sidebar?: ReactNode; children: ReactNode }) {
  return (
    <div className="layout">
      <nav className="sidebar" data-pp-zone="sidebar">
        {sidebar}
      </nav>
      <main data-pp-ready={ready}>{children}</main>
    </div>
  );
}

export function Filler({ seed, count }: { seed: number; count: number }) {
  return filler(seed, count).map((text, i) => (
    <p key={i} className="filler">
      {text}
    </p>
  ));
}
