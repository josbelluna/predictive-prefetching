import type { Metadata } from "next";
import Link from "pp-next/link";
import type { ReactNode } from "react";
import { DemoProvider } from "@/components/demo-provider";
import { categories, labelOf } from "@/lib/catalog";
import { DOC_PAGES, DOC_SECTIONS, NEWS_CATEGORIES, title } from "@/lib/content";
import "./globals.css";

export const metadata: Metadata = { title: "pp demo" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <DemoProvider>
          <header data-pp-zone="topnav">
            <span className="brand">pp demo</span>
            <Link href="/">Home</Link>
            <Link href="/docs">Docs</Link>
            <Link href="/shop">Shop</Link>
            <Link href="/news">News</Link>
            <Link href="/cart">Cart</Link>
            {DOC_SECTIONS.map((s) => (
              <Link key={s} href={`/docs/${s}`}>
                {title(s)}
              </Link>
            ))}
            {categories(6).map((c) => (
              <Link key={c} href={c}>
                {labelOf(c)}
              </Link>
            ))}
          </header>
          {children}
          <footer data-pp-zone="footer">
            {NEWS_CATEGORIES.map((c) => (
              <Link key={c} href={`/news/${c}`}>
                News: {title(c)}
              </Link>
            ))}
            {DOC_SECTIONS.flatMap((s) =>
              DOC_PAGES.slice(0, 3).map((p) => (
                <Link key={`${s}/${p}`} href={`/docs/${s}/${p}`}>
                  {title(s)}: {title(p)}
                </Link>
              )),
            )}
          </footer>
        </DemoProvider>
      </body>
    </html>
  );
}
