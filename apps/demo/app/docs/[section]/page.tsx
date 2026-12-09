import { connection } from "next/server";
import Link from "pp-next/link";
import { Filler, Page } from "@/components/page";
import { DocsSidebar } from "@/components/sidebars";
import { DOC_PAGES, serverDelay, title } from "@/lib/content";

export default async function DocsSection({ params }: PageProps<"/docs/[section]">) {
  const { section } = await params;
  await connection();
  await serverDelay();
  return (
    <Page ready={`/docs/${section}`} sidebar={<DocsSidebar />}>
      <h1>{title(section)}</h1>
      <ul>
        {DOC_PAGES.map((p) => (
          <li key={p}>
            <Link href={`/docs/${section}/${p}`}>{title(p)}</Link>
          </li>
        ))}
      </ul>
      <Filler seed={3} count={4} />
    </Page>
  );
}
