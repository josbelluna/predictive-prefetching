import Link from "pp-next/link";
import { Fragment } from "react";
import { categories, labelOf } from "@/lib/catalog";
import { DOC_PAGES, DOC_SECTIONS, NEWS_CATEGORIES, title } from "@/lib/content";

export function DocsSidebar() {
  return DOC_SECTIONS.map((s) => (
    <Fragment key={s}>
      <strong>{title(s)}</strong>
      {DOC_PAGES.map((p) => (
        <Link key={p} href={`/docs/${s}/${p}`}>
          {title(p)}
        </Link>
      ))}
    </Fragment>
  ));
}

export function ShopSidebar() {
  return categories(20).map((c) => (
    <Link key={c} href={c}>
      {labelOf(c)}
    </Link>
  ));
}

export function NewsSidebar() {
  return NEWS_CATEGORIES.map((c) => (
    <Link key={c} href={`/news/${c}`}>
      {title(c)}
    </Link>
  ));
}
