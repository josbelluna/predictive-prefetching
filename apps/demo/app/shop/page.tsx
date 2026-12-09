import { connection } from "next/server";
import Link from "pp-next/link";
import { Exits } from "@/components/exits";
import { Page } from "@/components/page";
import { ShopSidebar } from "@/components/sidebars";
import { categories, labelOf } from "@/lib/catalog";
import { serverDelay } from "@/lib/content";

export default async function Shop() {
  await connection();
  await serverDelay();
  const all = categories();
  return (
    <Page ready="/shop" sidebar={<ShopSidebar />}>
      <h1>Shop</h1>
      <div className="grid" data-pp-zone="grid">
        {all.map((c) => (
          <Link key={c} href={c} className="card">
            {labelOf(c)}
          </Link>
        ))}
      </div>
      <Exits pathname="/shop" skip={all} />
    </Page>
  );
}
