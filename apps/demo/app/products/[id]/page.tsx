import { connection } from "next/server";
import { Exits } from "@/components/exits";
import { GoButton } from "@/components/go-button";
import { Filler, Page } from "@/components/page";
import { ShopSidebar } from "@/components/sidebars";
import { labelOf, priceOf } from "@/lib/catalog";
import { hashOf, serverDelay } from "@/lib/content";

export default async function Product({ params }: PageProps<"/products/[id]">) {
  const { id } = await params;
  await connection();
  await serverDelay();
  const pathname = `/products/${id}`;
  return (
    <Page ready={pathname} sidebar={<ShopSidebar />}>
      <h1>{labelOf(pathname)}</h1>
      <p className="price">${priceOf(pathname)}</p>
      <p>
        <GoButton href="/cart">Add to cart and view cart</GoButton>
      </p>
      <Filler seed={hashOf(id)} count={3} />
      <h2>Related</h2>
      <Exits pathname={pathname} skip={["/cart"]} />
    </Page>
  );
}
