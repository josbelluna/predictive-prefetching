import Link from "pp-next/link";
import { GoButton } from "@/components/go-button";
import { ProductGrid } from "@/components/product-grid";
import { exitsOf } from "@/lib/catalog";

/**
 * Where the store's visitors went from `pathname`, most taken first: products
 * as cards, the rest as links, and buttons for the exits they mostly took
 * without a link. `skip` leaves out exits the page already has an element for.
 */
export function Exits({ pathname, skip = [] }: { pathname: string; skip?: readonly string[] }) {
  const exits = exitsOf(pathname).filter((e) => !skip.includes(e.href));
  const buttons = exits.filter((e) => e.button);
  const products = exits.filter((e) => !e.button && e.href.startsWith("/products/")).map((e) => e.href);
  const others = exits.filter((e) => !e.button && !e.href.startsWith("/products/"));
  return (
    <>
      {buttons.length > 0 && (
        <p className="actions">
          {buttons.map((e) => (
            <GoButton key={e.href} href={e.href}>
              {e.label}
            </GoButton>
          ))}
        </p>
      )}
      {products.length > 0 && <ProductGrid products={products} />}
      {others.length > 0 && (
        <>
          <h2>More from the store</h2>
          <div className="related" data-pp-zone="related">
            {others.map((e) => (
              <Link key={e.href} href={e.href}>
                {e.label}
              </Link>
            ))}
          </div>
        </>
      )}
    </>
  );
}
