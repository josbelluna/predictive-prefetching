"use client";

import NextLink from "next/link";
import { forwardRef, type ComponentPropsWithoutRef } from "react";
import { useExperimentArm } from "./context";

export type LinkProps = ComponentPropsWithoutRef<typeof NextLink>;

/**
 * Leaves Next.js prefetching intact only for the stock experiment arm.
 * Before config resolves (and outside the provider), predictive prefetching
 * owns the budget. In the speculation arm a link with a string `href` is a
 * plain anchor: the browser can only use a document its Speculation Rules
 * prefetched for a full navigation, not for a client-side route change.
 */
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ prefetch, ...props }, ref) {
  const arm = useExperimentArm();
  if (arm === "speculation" && typeof props.href === "string") {
    const href = props.href;
    const { href: _href, as: _as, replace: _replace, scroll: _scroll, shallow: _shallow, passHref: _passHref, locale: _locale, legacyBehavior: _legacy, onNavigate: _onNavigate, ...anchor } =
      props as LinkProps & { onNavigate?: unknown };
    return <a ref={ref} href={href} {...(anchor as ComponentPropsWithoutRef<"a">)} />;
  }
  const resolvedPrefetch = prefetch === undefined ? (arm === "stock" ? undefined : false) : prefetch;
  return <NextLink ref={ref} {...props} {...(resolvedPrefetch === undefined ? {} : { prefetch: resolvedPrefetch })} />;
});

export default Link;
