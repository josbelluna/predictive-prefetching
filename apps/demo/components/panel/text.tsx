import { Fragment } from "react";
import type { MapperCondition, MapperRule, Route } from "pp-sdk";
import { groupName, kindOf, pct, VIA_TEXT } from "@/lib/panel-logic";
import type { PrefetchEntry } from "@/lib/store";

export function Code({ children }: { children: string }) {
  return <code>{children}</code>;
}

export function RoutePath({ routes }: { routes: readonly Route[] }) {
  return routes.map((r, i) => (
    <Fragment key={i}>
      {i > 0 && " → "}
      <Code>{r}</Code>
    </Fragment>
  ));
}

/** A form ID is a slug or, for a form known by its action, a template. */
function FormName({ id }: { id: string }) {
  return id.startsWith("/") ? <Code>{id}</Code> : <>“{id}”</>;
}

/** When a rule fires, in a few words. */
export function WhenText({ when }: { when: MapperCondition }) {
  switch (kindOf(when)) {
    case "land":
      return <>On load</>;
    case "scroll":
      return <>Scroll {(when as { scroll: number }).scroll}%</>;
    case "dwell":
      return <>After {(when as { dwell_ms: number }).dwell_ms / 1000} s</>;
    case "area":
      return <>Pointer in {groupName((when as { area: string }).area)}</>;
    case "hover":
      return (
        <>
          Hover <Code>{(when as { hover: Route }).hover}</Code>
        </>
      );
    default:
      return (
        <>
          Start form <FormName id={(when as { form: string }).form} />
        </>
      );
  }
}

export function FromText({ rule }: { rule: MapperRule | undefined }) {
  if (!rule?.after?.length) return null;
  return (
    <span className="muted">
      {" "}
      (from <RoutePath routes={rule.after} />)
    </span>
  );
}

/** Why one prefetch happened: the moment its rule fired, and how often earlier visitors went there next. */
export function WhyText({ entry }: { entry: PrefetchEntry }) {
  return (
    <>
      <WhenText when={entry.rule.when} />: {pct(entry.p)} of earlier visitors here
      {entry.rule.after?.length ? (
        <>
          {" "}
          after <RoutePath routes={entry.rule.after} />
        </>
      ) : null}{" "}
      went to <Code>{entry.target}</Code> next{entry.via ? `, URL from ${VIA_TEXT[entry.via]}` : ""}
    </>
  );
}
