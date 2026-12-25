export const CURRENCY = "bdt";
export const DELIVERY_CHARGE = 60;
export const FREE_DELIVERY_THRESHOLD = 1000;
export const MAX_QUANTITY_PER_ITEM = 50;

export function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * The price a customer actually pays for one unit of a product. Only a
 * discount that is strictly lower than the regular price is honoured.
 */
export function getEffectivePrice(product) {
  const price = Number(product?.price);
  const discountPrice = Number(product?.discountPrice);

  if (
    Number.isFinite(discountPrice) &&
    discountPrice > 0 &&
    discountPrice < price
  ) {
    return roundMoney(discountPrice);
  }

  return roundMoney(Number.isFinite(price) ? price : 0);
}

export function getDiscountPercent(product) {
  const price = Number(product?.price);
  const effective = getEffectivePrice(product);

  if (!Number.isFinite(price) || price <= 0 || effective >= price) {
    return 0;
  }

  return Math.round(((price - effective) / price) * 100);
}

export function calculateDeliveryCharge(subtotal) {
  const value = roundMoney(subtotal);

  if (value <= 0) {
    return 0;
  }

  return value >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_CHARGE;
}

/**
 * Calculates the authoritative cart/order totals from server-side line items.
 * Each line must have { price, quantity } where `price` is the effective price
 * read from MongoDB — never a price sent by the browser.
 */
export function calculateTotals(lines) {
  let subtotal = 0;
  let itemCount = 0;

  for (const line of lines) {
    const price = roundMoney(line.price);
    const quantity = Number(line.quantity);

    if (!Number.isFinite(price) || !Number.isInteger(quantity) || quantity < 0) {
      continue;
    }

    subtotal = roundMoney(subtotal + price * quantity);
    itemCount += quantity;
  }

  const deliveryCharge = calculateDeliveryCharge(subtotal);

  return {
    itemCount,
    subtotal,
    deliveryCharge,
    total: roundMoney(subtotal + deliveryCharge),
    freeDeliveryThreshold: FREE_DELIVERY_THRESHOLD,
    currency: "BDT",
  };
}

/** Stripe expects the amount in the smallest currency unit (paisa for BDT). */
export function toStripeAmount(amount) {
  return Math.round(roundMoney(amount) * 100);
}
