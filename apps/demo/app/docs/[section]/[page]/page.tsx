import { connection } from "next/server";
import Link from "pp-next/link";
import { Filler, Page } from "@/components/page";
import { DocsSidebar } from "@/components/sidebars";
import { DOC_PAGES, hashOf, serverDelay, title } from "@/lib/content";

export default async function DocsPage({ params }: PageProps<"/docs/[section]/[page]">) {
  const { section, page } = await params;
  await connection();
  await serverDelay();
  const path = `/docs/${section}/${page}`;
  const i = DOC_PAGES.indexOf(page);
  const prev = i > 0 ? DOC_PAGES[i - 1] : undefined;
  const next = i >= 0 ? DOC_PAGES[i + 1] : undefined;
  return (
    <Page ready={path} sidebar={<DocsSidebar />}>
      <h1>
        {title(section)}: {title(page)}
      </h1>
      <Filler seed={hashOf(path)} count={10} />
      <div className="pager">
        {prev ? <Link href={`/docs/${section}/${prev}`}>← {title(prev)}</Link> : <span />}
        {next && <Link href={`/docs/${section}/${next}`}>{title(next)} →</Link>}
      </div>
    </Page>
  );
}
