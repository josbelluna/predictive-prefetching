"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/**
 * A button the router handles: a route change with no link for the executor to find.
 * `data-go` is for the browser replay (pp-bench); the executor does not read it.
 */
export function GoButton({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <button type="button" data-go={href} onClick={() => router.push(href)}>
      {children}
    </button>
  );
}
