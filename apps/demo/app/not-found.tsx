import Link from "pp-next/link";
import { Page } from "@/components/page";

export default function NotFound() {
  return (
    <Page ready="not-found" sidebar={<Link href="/">Home</Link>}>
      <h1>Not found</h1>
      <p>This page is outside the route manifest, so it emits no telemetry.</p>
    </Page>
  );
}
