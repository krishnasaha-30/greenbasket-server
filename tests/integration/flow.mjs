// Flow helpers shared by the integration scenarios.
import { POST, DELETE, GET, db, ObjectId, trackOrder } from "./lib.mjs";

export const ADDRESS = {
  name: "Sadia Islam",
  phone: "+8801811111111",
  address: "House 12, Road 5, Dhanmondi",
  city: "Dhaka",
  notes: "Call before delivery",
};

export const P = {
  tomato: "6d0000000000000000000001",
  spinach: "6d0000000000000000000002",
  onion: "6d0000000000000000000003",
  potato: "6d0000000000000000000004",
  chili: "6d0000000000000000000005",
  mango: "6d0000000000000000000006",
  banana: "6d0000000000000000000007",
  apple: "6d0000000000000000000008",
  milk: "6d0000000000000000000009",
  egg: "6d0000000000000000000010",
  butter: "6d0000000000000000000011",
  rice: "6d0000000000000000000012",
  peanut: "6d0000000000000000000013",
  almond: "6d0000000000000000000014",
  chicken: "6d0000000000000000000015",
  fish: "6d0000000000000000000016",
  oil: "6d0000000000000000000017",
  turmeric: "6d0000000000000000000018",
  spices: "6d0000000000000000000019",
  tea: "6d0000000000000000000020",
  juice: "6d0000000000000000000021",
  cookies: "6d0000000000000000000022",
  bread: "6d0000000000000000000023",
  oats: "6d0000000000000000000024",
  honey: "6d0000000000000000000025",
  syrup: "6d0000000000000000000026",
};

export const C = {
  veg: "6b0000000000000000000001",
  fruits: "6b0000000000000000000002",
  dairy: "6b0000000000000000000003",
  grains: "6b0000000000000000000004",
  oilSpices: "6b0000000000000000000005",
  meatFish: "6b0000000000000000000006",
  snacks: "6b0000000000000000000007",
  bakery: "6b0000000000000000000008",
};

export const S = {
  rahim: "6c0000000000000000000001",
  karim: "6c0000000000000000000002",
  nusrat: "6c0000000000000000000003",
};

export const taka = (n) => `৳${Number(n).toLocaleString("en-US")}`;

export async function resetCart(ctx) {
  return DELETE("/api/cart", { token: ctx.customer.token });
}
export async function addCart(ctx, productId, quantity = 1, token = ctx.customer.token) {
  return POST("/api/cart", { token, body: { productId, quantity } });
}
export async function createOrder(ctx, token = ctx.customer.token, address = ADDRESS) {
  return POST("/api/orders", { token, body: { shippingAddress: address } });
}
export async function getOrder(ctx, orderId, token = ctx.customer.token) {
  return GET(`/api/orders/${orderId}`, { token });
}
export async function cartView(ctx) {
  return GET("/api/cart", { token: ctx.customer.token });
}

/** Creates a Stripe Checkout Session. Falls back to a synthetic session record. */
export async function ensureSession(ctx, order) {
  const res = await POST("/api/payments/create-checkout-session", {
    token: ctx.customer.token,
    body: { orderId: order._id },
  });
  if (res.status === 201 && res.data?.sessionId) {
    return { real: true, sessionId: res.data.sessionId, url: res.data.url, res };
  }
  ctx.fallbackSeq += 1;
  const sessionId = `cs_test_gbfallback_${Date.now().toString(36)}_${ctx.fallbackSeq}`;
  const now = new Date();
  await db.collection("orders").updateOne(
    { _id: new ObjectId(order._id) },
    { $set: { stripeSessionId: sessionId, updatedAt: now } },
  );
  await db.collection("payments").insertOne({
    orderId: new ObjectId(order._id),
    userId: new ObjectId(order.userId),
    stripeSessionId: sessionId,
    paymentIntentId: null,
    amount: order.totalAmount,
    currency: "bdt",
    status: "pending",
    method: "stripe",
    createdAt: now,
    updatedAt: now,
  });
  return { real: false, sessionId, url: null, res };
}

/** Runs one complete "add items, place order" flow for the demo customer. */
export async function placeOrder(ctx, items, { track = true } = {}) {
  await resetCart(ctx);
  for (const [productId, quantity] of items) {
    await addCart(ctx, productId, quantity);
  }
  const res = await createOrder(ctx);
  if (res.status === 201 && res.data?.order && track) trackOrder(res.data.order);
  return res;
}

export function findPayment(payments, sessionId) {
  return (payments?.items ?? []).find((p) => p.stripeSessionId === sessionId);
}
