import { connection } from "next/server";
import { CartForm } from "@/components/cart-form";
import { Exits } from "@/components/exits";
import { Filler, Page } from "@/components/page";
import { serverDelay } from "@/lib/content";

export default async function Cart() {
  await connection();
  await serverDelay();
  return (
    <Page ready="/cart">
      <h1>Cart</h1>
      <CartForm />
      <Exits pathname="/cart" />
      <Filler seed={4} count={1} />
    </Page>
  );
}
