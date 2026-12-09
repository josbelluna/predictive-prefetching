import Form from "next/form";
import { connection } from "next/server";
import { Exits } from "@/components/exits";
import { GoButton } from "@/components/go-button";
import { Page } from "@/components/page";
import { nextCheckoutStep, serverDelay, title, type CheckoutStep } from "@/lib/content";

/** One checkout step; its form is known by its action's template, the next step's route. */
export async function CheckoutStepPage({ step }: { step: CheckoutStep }) {
  await connection();
  await serverDelay();
  const next = nextCheckoutStep(step);
  return (
    <Page ready={`/checkout/${step}`}>
      <h1>Checkout: {title(step)}</h1>
      {next ? (
        <Form className="form" action={`/checkout/${next}`} prefetch={false}>
          <label>
            {title(step)} <input name="detail" autoComplete="off" />
          </label>
          <button>Continue to {title(next)}</button>
        </Form>
      ) : (
        <p>Done.</p>
      )}
      <p>
        <GoButton href="/cart">Back to cart</GoButton>
      </p>
      <Exits pathname={`/checkout/${step}`} skip={["/cart"]} />
    </Page>
  );
}
