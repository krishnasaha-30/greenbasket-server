import {
  cleanString,
  isRecord,
  optionalString,
  toObjectId,
} from "./validation.js";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
];

export const PAYMENT_STATUSES = ["pending", "paid", "failed", "cancelled"];

/** Status changes a store manager (or admin) may apply after payment. */
export const FULFILMENT_TRANSITIONS = {
  pending: ["cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["shipped"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

/** Statuses the dashboard UI should offer for an order, given the actor's role. */
export function getAllowedTransitions(role, order) {
  if (role === "customer") {
    return order.orderStatus === "pending" && order.paymentStatus !== "paid"
      ? ["cancelled"]
      : [];
  }

  if (role !== "manager" && role !== "admin") {
    return [];
  }

  const candidates = FULFILMENT_TRANSITIONS[order.orderStatus] ?? [];

  return candidates.filter(
    (to) => !(to === "cancelled" && order.paymentStatus === "paid"),
  );
}

/**
 * Decides whether a status change is allowed.
 * Customers may only cancel their own unpaid, still-pending order.
 */
export function validateStatusTransition({ role, from, to, paymentStatus }) {
  if (!ORDER_STATUSES.includes(to)) {
    return { error: "Invalid order status." };
  }

  if (from === to) {
    return { error: `The order is already ${to}.` };
  }

  if (role === "customer") {
    if (to !== "cancelled") {
      return { error: "You can only cancel an order." };
    }

    if (from !== "pending" || paymentStatus === "paid") {
      return {
        error:
          "This order can no longer be cancelled online. Please contact support.",
      };
    }

    return { data: { status: "cancelled" } };
  }

  if (role !== "manager" && role !== "admin") {
    return { error: "Forbidden" };
  }

  if (!FULFILMENT_TRANSITIONS[from]?.includes(to)) {
    return { error: `An order that is ${from} cannot be moved to ${to}.` };
  }

  if (to === "cancelled" && paymentStatus === "paid") {
    return {
      error:
        "Paid orders cannot be cancelled from the dashboard. Contact support for a refund.",
    };
  }

  return { data: { status: to } };
}

/** Validates the delivery address sent at checkout. */
export function validateShippingAddress(input) {
  if (!isRecord(input)) {
    return { error: "Delivery address is required." };
  }

  const name = cleanString(input.name, 80);
  const phone = cleanString(input.phone, 20);
  const address = cleanString(input.address, 300);
  const city = cleanString(input.city, 60);
  const notes = optionalString(input.notes, 300);

  if (!name || name.length < 2) {
    return { error: "Enter the recipient's full name." };
  }

  if (!phone || !/^[0-9+\-\s()]{7,20}$/.test(phone)) {
    return { error: "Enter a valid phone number." };
  }

  if (!address || address.length < 6) {
    return { error: "Enter a complete delivery address." };
  }

  if (!city) {
    return { error: "Enter your city or area." };
  }

  if (notes === null) {
    return { error: "Delivery notes are too long." };
  }

  return { data: { name, phone, address, city, notes } };
}

/** Validates the quantity sent when adding/updating cart items. */
export function validateQuantity(value, { min = 1, max = 50 } = {}) {
  const quantity = typeof value === "string" ? Number(value) : value;

  if (!Number.isInteger(quantity) || quantity < min || quantity > max) {
    return { error: `Quantity must be a whole number between ${min} and ${max}.` };
  }

  return { data: quantity };
}

export function validateCartProductId(value) {
  const productId = toObjectId(value);

  if (!productId) {
    return { error: "Invalid product ID." };
  }

  return { data: productId };
}
