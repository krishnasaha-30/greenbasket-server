import Stripe from "stripe";
import { randomBytes } from "node:crypto";

import { carts, categories, orders, payments, products, stores } from "../db.js";
import { calculateTotals, getEffectivePrice, roundMoney } from "./pricing.js";
import { toObjectId } from "./validation.js";

/**
 * Creates an order from the customer's cart.
 *
 * - Prices, names and stock come from MongoDB, never from the browser.
 * - Stock is reserved atomically while the order is waiting for payment.
 * - If anything fails midway, every reservation made so far is rolled back.
 *
 * Returns { data: { order } } or { error: { status, message } }.
 */
export async function createOrderFromCart(user, shippingAddress) {
  const cart = await carts.findOne({ userId: user._id });

  if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
    return { error: { status: 400, message: "Your cart is empty." } };
  }

  const cartItems = [...cart.items].sort((a, b) =>
    String(a.productId).localeCompare(String(b.productId)),
  );

  const productIds = cartItems.map((item) => item.productId);
  const productDocs = await products.find({ _id: { $in: productIds } }).toArray();
  const productMap = new Map(productDocs.map((product) => [String(product._id), product]));

  const storeIds = [...new Set(productDocs.map((product) => product.storeId))];
  const categoryIds = [...new Set(productDocs.map((product) => product.categoryId))];
  const [storeDocs, activeCategoryDocs] = await Promise.all([
    stores.find({ _id: { $in: storeIds } }).toArray(),
    categories.find({ _id: { $in: categoryIds }, status: "active" }).toArray(),
  ]);
  const storeMap = new Map(storeDocs.map((store) => [String(store._id), store]));
  const activeCategoryIds = new Set(activeCategoryDocs.map((category) => String(category._id)));

  const lines = [];

  for (const item of cartItems) {
    const product = productMap.get(String(item.productId));

    if (!product) {
      return {
        error: {
          status: 409,
          message: "An item in your cart is no longer available. Please review your cart.",
        },
      };
    }

    const store = storeMap.get(String(product.storeId));

    if (!store || store.status !== "approved") {
      return {
        error: {
          status: 409,
          message: `"${product.name}" is not available because its store is not active.`,
        },
      };
    }

    if (product.status !== "active" || !activeCategoryIds.has(String(product.categoryId))) {
      return {
        error: {
          status: 409,
          message: `"${product.name}" is no longer available. Please remove it from your cart.`,
        },
      };
    }

    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      return {
        error: {
          status: 400,
          message: "Your cart contains an invalid quantity. Please review your cart.",
        },
      };
    }

    if (product.stock < quantity) {
      return {
        error: {
          status: 409,
          message: `Only ${product.stock} unit(s) of "${product.name}" are left in stock.`,
        },
      };
    }

    const unitPrice = getEffectivePrice(product);

    lines.push({
      productId: product._id,
      name: product.name,
      image: product.image || null,
      unit: product.unit,
      price: roundMoney(Number(product.price)),
      discountPrice:
        product.discountPrice === null || product.discountPrice === undefined
          ? null
          : roundMoney(Number(product.discountPrice)),
      unitPrice,
      quantity,
      lineTotal: roundMoney(unitPrice * quantity),
      storeId: product.storeId,
    });
  }

  const storeIdsInLines = [...new Set(lines.map((line) => String(line.storeId)))];
  if (storeIdsInLines.length !== 1) {
    return {
      error: {
        status: 409,
        message: "Your cart can only contain products from one store at a time.",
      },
    };
  }

  const storeId = lines[0].storeId;
  const totals = calculateTotals(lines.map((line) => ({ price: line.unitPrice, quantity: line.quantity })));

  if (totals.subtotal <= 0) {
    return { error: { status: 400, message: "Your cart is empty." } };
  }

  // Reserve stock atomically, item by item. Roll back on the first failure.
  const reserved = [];

  for (const line of lines) {
    const reservedProduct = await products.findOneAndUpdate(
      {
        _id: line.productId,
        status: "active",
        stock: { $gte: line.quantity },
      },
      { $inc: { stock: -line.quantity } },
      { returnDocument: "after" },
    );

    if (!reservedProduct) {
      for (const previous of reserved) {
        await products.updateOne(
          { _id: previous.productId },
          { $inc: { stock: previous.quantity } },
        );
      }

      return {
        error: {
          status: 409,
          message: `"${line.name}" does not have enough stock. Please update your cart.`,
        },
      };
    }

    reserved.push(line);
  }

  const now = new Date();
  const order = {
    orderNumber: generateOrderNumber(),
    userId: user._id,
    storeId,
    items: lines,
    subtotal: totals.subtotal,
    deliveryCharge: totals.deliveryCharge,
    totalAmount: totals.total,
    shippingAddress,
    paymentMethod: "stripe",
    paymentStatus: "pending",
    orderStatus: "pending",
    stripeSessionId: null,
    paymentIntentId: null,
    stockRestored: false,
    statusHistory: [{ status: "pending", at: now, note: "Order placed" }],
    createdAt: now,
    updatedAt: now,
  };

  try {
    const result = await orders.insertOne(order);
    order._id = result.insertedId;
    return { data: { order } };
  } catch (error) {
    for (const line of reserved) {
      await products.updateOne(
        { _id: line.productId },
        { $inc: { stock: line.quantity } },
      );
    }
    throw error;
  }
}

function generateOrderNumber() {
  const now = new Date();
  const year = String(now.getFullYear()).slice(-2);
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `GB-${year}${month}${day}-${suffix}`;
}

/**
 * Gives reserved stock back exactly once. The atomic claim on stockRestored
 * makes this safe against duplicate webhook deliveries and double clicks.
 */
export async function restoreOrderStock(orderId) {
  const previous = await orders.findOneAndUpdate(
    { _id: orderId, stockRestored: { $ne: true } },
    { $set: { stockRestored: true, updatedAt: new Date() } },
    { returnDocument: "before" },
  );

  if (!previous) {
    return false;
  }

  for (const item of previous.items || []) {
    await products.updateOne(
      { _id: item.productId },
      { $inc: { stock: item.quantity } },
    );
  }

  return true;
}

/**
 * Marks an order as paid after Stripe has confirmed the payment and stores
 * are notified. Safe to call multiple times (webhook + success redirect):
 * the status update is conditional on the order not being paid yet.
 */
export async function finalizeOrderPaid(orderId, { sessionId, paymentIntentId }) {
  const now = new Date();
  const setFields = {
    paymentStatus: "paid",
    paidAt: now,
    updatedAt: now,
  };

  if (paymentIntentId) {
    setFields.paymentIntentId = paymentIntentId;
  }

  const updatedOrder = await orders.findOneAndUpdate(
    {
      _id: orderId,
      paymentStatus: { $ne: "paid" },
      orderStatus: { $ne: "cancelled" },
    },
    {
      $set: { ...setFields, orderStatus: "confirmed" },
      $push: {
        statusHistory: {
          status: "confirmed",
          at: now,
          note: "Payment confirmed",
        },
      },
    },
    { returnDocument: "after" },
  );

  if (updatedOrder) {
    // Popularity is counted once, when the payment is confirmed.
    for (const item of updatedOrder.items || []) {
      await products.updateOne(
        { _id: item.productId },
        { $inc: { sold: item.quantity } },
      );
    }

    // Remove the purchased products from the customer's cart.
    const purchasedIds = (updatedOrder.items || []).map((item) => item.productId);
    if (purchasedIds.length > 0) {
      await carts.updateOne(
        { userId: updatedOrder.userId },
        { $pull: { items: { productId: { $in: purchasedIds } } }, $set: { updatedAt: now } },
      );
    }
  }

  // Keep the payment record in sync with Stripe.
  if (sessionId) {
    await payments.updateOne(
      { stripeSessionId: sessionId },
      {
        $set: {
          status: "paid",
          paymentIntentId: paymentIntentId || null,
          updatedAt: now,
        },
      },
    );
  }

  const order = updatedOrder || (await orders.findOne({ _id: orderId }));
  return { order, changed: Boolean(updatedOrder) };
}

/**
 * Cancels an unpaid pending order and releases its reserved stock.
 * Used by the Stripe expiry webhook, the cancel page and the customer's
 * "cancel order" action.
 */
export async function cancelPendingOrder(
  orderId,
  {
    paymentStatus = "cancelled",
    note = "Order cancelled",
    fromStatuses = ["pending"],
  } = {},
) {
  const now = new Date();
  const previous = await orders.findOneAndUpdate(
    {
      _id: orderId,
      orderStatus: { $in: fromStatuses },
      paymentStatus: { $ne: "paid" },
    },
    {
      $set: {
        orderStatus: "cancelled",
        paymentStatus,
        cancelledAt: now,
        updatedAt: now,
      },
      $push: { statusHistory: { status: "cancelled", at: now, note } },
    },
    { returnDocument: "after" },
  );

  if (previous) {
    await restoreOrderStock(orderId);
    await payments.updateOne(
      { orderId, status: "pending" },
      { $set: { status: paymentStatus, updatedAt: now } },
    );
  }

  return previous || (await orders.findOne({ _id: orderId }));
}

/**
 * Records a verified Stripe webhook event once. Reuses the same
 * insert-then-process pattern as the previous project: an event is stored as
 * "processing" with a unique _id (event.id); duplicates return early.
 */
export async function claimStripeEvent(stripeEventsCollection, event) {
  const existing = await stripeEventsCollection.findOne({ _id: event.id });

  if (existing?.status === "processed") {
    return { duplicate: true };
  }

  if (!existing) {
    await stripeEventsCollection.insertOne({
      _id: event.id,
      type: event.type,
      status: "processing",
      createdAt: new Date(),
    });
  }

  return { duplicate: false };
}

export function buildStripeLineItems(order) {
  const lineItems = order.items.map((item) => ({
    price_data: {
      currency: "bdt",
      product_data: {
        name: item.name.slice(0, 120),
        description: `${item.unit} × ${item.quantity}`,
      },
      unit_amount: Math.round(roundMoney(item.unitPrice) * 100),
    },
    quantity: item.quantity,
  }));

  if (order.deliveryCharge > 0) {
    lineItems.push({
      price_data: {
        currency: "bdt",
        product_data: { name: "Delivery charge" },
        unit_amount: Math.round(roundMoney(order.deliveryCharge) * 100),
      },
      quantity: 1,
    });
  }

  return lineItems;
}

export { Stripe };
