import { forwardRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: forwardRef<HTMLAnchorElement, Record<string, unknown>>(function MockNextLink(props, ref) {
    const { children, prefetch, ...rest } = props;
    return (
      <a
        ref={ref}
        {...rest}
        data-has-prefetch={Object.hasOwn(props, "prefetch") ? "yes" : "no"}
        data-prefetch={String(prefetch)}
      >
        {children as React.ReactNode}
      </a>
    );
  }),
}));

import { ExperimentArmContext } from "../src";
import Link from "../src/link";

afterEach(cleanup);

describe("Link", () => {
  it("disables prefetch before config and outside a provider", () => {
    const link = render(<Link href="/next">Next</Link>).getByRole("link");
    expect(link.dataset.hasPrefetch).toBe("yes");
    expect(link.dataset.prefetch).toBe("false");
  });

  it("leaves the Next.js default in the stock arm", () => {
    const link = render(
      <ExperimentArmContext.Provider value="stock">
        <Link href="/next">Next</Link>
      </ExperimentArmContext.Provider>,
    ).getByRole("link");
    expect(link.dataset.hasPrefetch).toBe("no");
  });

  it("disables non-stock arms and honors an explicit caller override", () => {
    const view = render(
      <ExperimentArmContext.Provider value="graph">
        <Link href="/next">Next</Link>
      </ExperimentArmContext.Provider>,
    );
    expect(view.getByRole("link").dataset.prefetch).toBe("false");

    view.rerender(
      <ExperimentArmContext.Provider value="graph">
        <Link href="/next" prefetch>Next</Link>
      </ExperimentArmContext.Provider>,
    );
    expect(view.getByRole("link").dataset.prefetch).toBe("true");
  });

  it("renders a plain anchor in the speculation arm, so the browser's prefetched document is used", () => {
    const link = render(
      <ExperimentArmContext.Provider value="speculation">
        <Link href="/next" replace scroll={false} className="nav">
          Next
        </Link>
      </ExperimentArmContext.Provider>,
    ).getByRole("link");
    expect(link.getAttribute("href")).toBe("/next");
    expect(link.className).toBe("nav");
    expect(link.dataset.hasPrefetch).toBeUndefined();
    expect(link.hasAttribute("replace")).toBe(false);
  });
});
