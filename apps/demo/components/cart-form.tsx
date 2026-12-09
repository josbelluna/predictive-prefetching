"use client";

import { useRouter } from "next/navigation";

/** A form with an explicit ID and no action: the app decides where it goes. */
export function CartForm() {
  const router = useRouter();
  return (
    <form
      className="form"
      data-pp-form="checkout"
      onSubmit={(event) => {
        event.preventDefault();
        router.push("/checkout/shipping");
      }}
    >
      <label>
        Email <input name="email" autoComplete="off" />
      </label>
      <button>Checkout</button>
    </form>
  );
}
