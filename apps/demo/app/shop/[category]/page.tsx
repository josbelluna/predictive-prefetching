import { connection } from "next/server";
import { Exits } from "@/components/exits";
import { Filler, Page } from "@/components/page";
import { ProductGrid } from "@/components/product-grid";
import { ShopSidebar } from "@/components/sidebars";
import { exitsOf, labelOf, topProducts } from "@/lib/catalog";
import { hashOf, serverDelay } from "@/lib/content";

export default async function ShopCategory({ params }: PageProps<"/shop/[category]">) {
  const { category } = await params;
  await connection();
  await serverDelay();
  const pathname = `/shop/${category}`;
  return (
    <Page ready={pathname} sidebar={<ShopSidebar />}>
      <h1>{labelOf(pathname)}</h1>
      {exitsOf(pathname).length > 0 ? <Exits pathname={pathname} /> : <ProductGrid products={topProducts(24)} />}
      <Filler seed={hashOf(category)} count={2} />
    </Page>
  );
}
