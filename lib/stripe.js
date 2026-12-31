import Stripe from "stripe";

let stripeClient;
let stripeClientKey;

/** Lazily creates one Stripe client for the process. */
export function getStripeClient() {
  const key = process.env.STRIPE_SECRET_KEY || process.env.STRIPE_API_KEY;

  if (!key) {
    return null;
  }

  if (!stripeClient || stripeClientKey !== key) {
    // The default API version of the installed SDK is used.
    stripeClient = new Stripe(key);
    stripeClientKey = key;
  }

  return stripeClient;
}

/** Removes any accidental secret key from log messages. */
export function getStripeErrorDetails(error) {
  const message = error instanceof Error ? error.message : "Unknown error";
  const key = process.env.STRIPE_SECRET_KEY || process.env.STRIPE_API_KEY;

  return key ? message.split(key).join("[redacted]") : message;
}

export function getStripeReferenceId(value) {
  if (typeof value === "string") {
    return value;
  }

  return typeof value?.id === "string" ? value.id : null;
}
