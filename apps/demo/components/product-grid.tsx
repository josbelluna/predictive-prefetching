import Link from "pp-next/link";
import { labelOf, priceOf } from "@/lib/catalog";

export function ProductGrid({ products }: { products: readonly string[] }) {
  return (
    <div className="grid" data-pp-zone="grid">
      {products.map((href) => (
        <Link key={href} className="card" href={href}>
          <strong>{labelOf(href)}</strong>
          <div className="price">${priceOf(href)}</div>
        </Link>
      ))}
    </div>
  );
}
