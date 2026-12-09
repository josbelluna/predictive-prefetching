import { connection } from "next/server";
import { Filler, Page } from "@/components/page";
import { NewsSidebar } from "@/components/sidebars";
import { hashOf, serverDelay } from "@/lib/content";

export default async function News() {
  await connection();
  await serverDelay();
  return (
    <Page ready="/news" sidebar={<NewsSidebar />}>
      <h1>News</h1>
      <Filler seed={hashOf("/news")} count={6} />
    </Page>
  );
}
