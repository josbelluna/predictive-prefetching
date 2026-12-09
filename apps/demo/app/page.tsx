import { connection } from "next/server";
import Link from "pp-next/link";
import { Exits } from "@/components/exits";
import { Filler, Page } from "@/components/page";
import { serverDelay } from "@/lib/content";

export default async function Home() {
  await connection();
  await serverDelay();
  return (
    <Page
      ready="/"
      sidebar={
        <>
          <Link href="/docs">Read the docs</Link>
          <Link href="/shop">Browse the shop</Link>
          <Link href="/news">Latest news</Link>
        </>
      }
    >
      <h1>Telemetry demo</h1>
      <p>
        Browse around. The shop mirrors the Google Merchandise Store of the public GA4 sample. The panel in the corner explains what this
        page will prefetch and why, based on what earlier visitors did next, and whether your last click was prefetched.
      </p>
      <Exits pathname="/" />
      <Filler seed={1} count={3} />
    </Page>
  );
}
