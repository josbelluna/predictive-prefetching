import { connection } from "next/server";
import Link from "pp-next/link";
import { Filler, Page } from "@/components/page";
import { DocsSidebar } from "@/components/sidebars";
import { DOC_SECTIONS, serverDelay, title } from "@/lib/content";

export default async function Docs() {
  await connection();
  await serverDelay();
  return (
    <Page ready="/docs" sidebar={<DocsSidebar />}>
      <h1>Docs</h1>
      {DOC_SECTIONS.map((s) => (
        <h2 key={s}>
          <Link href={`/docs/${s}`}>{title(s)}</Link>
        </h2>
      ))}
      <Filler seed={2} count={4} />
    </Page>
  );
}
