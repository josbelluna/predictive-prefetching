import { connection } from "next/server";
import { Filler, Page } from "@/components/page";
import { NewsSidebar } from "@/components/sidebars";
import { hashOf, serverDelay, title } from "@/lib/content";

export default async function NewsCategory({ params }: PageProps<"/news/[category]">) {
  const { category } = await params;
  await connection();
  await serverDelay();
  const path = `/news/${category}`;
  return (
    <Page ready={path} sidebar={<NewsSidebar />}>
      <h1>{title(category)}</h1>
      <Filler seed={hashOf(path)} count={6} />
    </Page>
  );
}
