import type { RouteMatcher } from "./manifest";
import type { Route } from "./schema";

/**
 * Tracked forms. A form's ID is its `data-pp-form`
 * value when that is a plain slug, else the template its `action` resolves
 * to. Field names and values are never read.
 */

const FORM_ATTRIBUTE = "data-pp-form";
/** A `data-pp-form` slug; the other kind of form ID is a route template. */
export const FORM_SLUG_PATTERN = /^[a-z0-9-]{1,32}$/;

/** The form that contains `target` or that `target` (a field outside the form element) is bound to. */
export function formOf(target: EventTarget | null): HTMLFormElement | undefined {
  const node = target as Node | null;
  const el = node && node.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  if (!el) return undefined;
  const bound = (el as Partial<HTMLInputElement>).form;
  if (bound) return bound;
  const form = el.closest("form");
  return form ?? undefined;
}

/** The form's ID, or `undefined` when the form is not tracked. */
export function formId(form: Element, matcher: RouteMatcher, base: string): string | undefined {
  const slug = form.getAttribute(FORM_ATTRIBUTE)?.trim().toLowerCase();
  if (slug && FORM_SLUG_PATTERN.test(slug)) return slug;
  return formAction(form, matcher, base)?.route;
}

/** Where the form submits, when its `action` names a page in the manifest. */
export function formAction(form: Element, matcher: RouteMatcher, base: string): { pathname: string; route: Route } | undefined {
  const action = form.getAttribute("action");
  if (!action) return undefined;
  const pathname = matcher.resolve(action, base);
  const route = pathname === undefined ? undefined : matcher.match(pathname);
  return pathname === undefined || route === undefined ? undefined : { pathname, route };
}
