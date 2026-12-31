import { Router } from "express";

import { orders, payments, stripeEvents } from "../db.js";
import { requireCustomer, verifyToken } from "../middleware/auth.js";
import {
  buildStripeLineItems,
  cancelPendingOrder,
  claimStripeEvent,
  finalizeOrderPaid,
} from "../lib/order-service.js";
import { roundMoney } from "../lib/pricing.js";
import {
  getStripeClient,
  getStripeErrorDetails,
  getStripeReferenceId,
} from "../lib/stripe.js";
import { serializeOrder } from "./orders.js";
import {
  paginationMeta,
  parsePagination,
  sendError,
  toObjectId,
} from "../lib/validation.js";

const router = Router();

const PAYMENT_FILTERS = ["pending", "paid", "failed", "cancelled"];

// Stripe requires `expires_at` to be at least 30 minutes after the session is
// created, so the request adds a one-minute buffer above the advertised
// 30-minute payment window.
const CHECKOUT_SESSION_TTL_SECONDS = 31 * 60;

export function serializePayment(payment) {
  return {
    _id: payment._id.toString(),
    orderId: payment.orderId.toString(),
    orderNumber: payment.order?.orderNumber ?? null,
    orderStatus: payment.order?.orderStatus ?? null,
    userId: payment.userId.toString(),
    stripeSessionId: payment.stripeSessionId ?? null,
    paymentIntentId: payment.paymentIntentId ?? null,
    amount: payment.amount,
    currency: payment.currency || "bdt",
    status: payment.status,
    method: payment.method || "stripe",
    createdAt: payment.createdAt,
    updatedAt: payment.updatedAt,
  };
}

function getClientUrl() {
  return (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");
}

/** POST /api/payments/create-checkout-session — start (or retry) Stripe Checkout. */
router.post("/create-checkout-session", verifyToken, requireCustomer, async (req, res) => {
  const orderId = toObjectId(req.body?.orderId);

  if (!orderId) {
    return sendError(res, 400, "Invalid order ID.");
  }

  const stripe = getStripeClient();

  if (!stripe) {
    return sendError(res, 503, "Online payments are not configured on the server yet.");
  }

  try {
    const order = await orders.findOne({ _id: orderId });

    if (!order || !order.userId.equals(req.user._id)) {
      return sendError(res, 404, "Order not found.");
    }

    if (order.paymentStatus === "paid") {
      return sendError(res, 409, "This order has already been paid.");
    }

    if (order.orderStatus !== "pending" || order.paymentStatus !== "pending") {
      return sendError(res, 409, "This order can no longer be paid online.");
    }

    // Re-check the amount from the stored, server-calculated order lines.
    const expectedTotal = roundMoney(
      order.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0) +
        order.deliveryCharge,
    );

    if (Math.abs(expectedTotal - order.totalAmount) > 0.01) {
      return sendError(res, 409, "This order total changed. Please place a new order.");
    }

    // Close any previous open session so two sessions can never be paid.
    if (order.stripeSessionId) {
      try {
        const previous = await stripe.checkout.sessions.retrieve(order.stripeSessionId);

        if (previous.payment_status === "paid") {
          await finalizeOrderPaid(order._id, {
            sessionId: previous.id,
            paymentIntentId: getStripeReferenceId(previous.payment_intent),
          });
          return sendError(res, 409, "This order has already been paid.");
        }

        if (previous.status === "open") {
          await stripe.checkout.sessions.expire(previous.id);
        }
      } catch (error) {
        console.error(
          "Could not close the previous Stripe Checkout Session:",
          getStripeErrorDetails(error),
        );
      }
    }

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      // Stripe's 2026-09-30 API version replaced `payment_method_types` with
      // `allowed_payment_method_types` for Checkout Sessions.
      allowed_payment_method_types: ["card"],
      line_items: buildStripeLineItems(order),
      customer_email: req.user.email || undefined,
      client_reference_id: order._id.toString(),
      metadata: {
        orderId: order._id.toString(),
        userId: req.user._id.toString(),
        orderNumber: order.orderNumber,
      },
      success_url: `${getClientUrl()}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${getClientUrl()}/payment/cancel?order_id=${order._id.toString()}`,
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SESSION_TTL_SECONDS,
    });

    if (!session.url) {
      throw new Error("Stripe did not return a Checkout URL.");
    }

    const now = new Date();

    await orders.updateOne(
      { _id: order._id },
      { $set: { stripeSessionId: session.id, updatedAt: now } },
    );

    await payments.insertOne({
      orderId: order._id,
      userId: req.user._id,
      stripeSessionId: session.id,
      paymentIntentId: null,
      amount: order.totalAmount,
      currency: "bdt",
      status: "pending",
      method: "stripe",
      createdAt: now,
      updatedAt: now,
    });

    return res.status(201).json({
      url: session.url,
      sessionId: session.id,
      orderId: order._id.toString(),
    });
  } catch (error) {
    console.error("Failed to create Stripe Checkout Session:", getStripeErrorDetails(error));
    return sendError(res, 502, "Could not start the payment right now. Please try again.");
  }
});

/**
 * POST /api/payments/verify — called by the success page. It asks Stripe for
 * the authoritative state of the session; it never trusts the redirect URL.
 */
router.post("/verify", verifyToken, requireCustomer, async (req, res) => {
  const sessionId = req.body?.sessionId;

  if (typeof sessionId !== "string" || !/^cs_(test|live)_[A-Za-z0-9_]+$/.test(sessionId)) {
    return sendError(res, 400, "Invalid checkout session.");
  }

  const stripe = getStripeClient();

  if (!stripe) {
    return sendError(res, 503, "Online payments are not configured on the server yet.");
  }

  try {
    let session;

    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (error) {
      if (error?.code === "resource_missing") {
        return sendError(res, 404, "Payment session not found.");
      }
      throw error;
    }

    const orderId = toObjectId(session.metadata?.orderId);

    // Only the customer who owns the session may inspect it.
    if (!orderId || session.metadata?.userId !== req.user._id.toString()) {
      return sendError(res, 404, "Payment session not found.");
    }

    if (session.payment_status === "paid") {
      const { order } = await finalizeOrderPaid(orderId, {
        sessionId: session.id,
        paymentIntentId: getStripeReferenceId(session.payment_intent),
      });

      return res.json({
        status: "paid",
        message: "Payment confirmed. Your order is confirmed.",
        order: order ? serializeOrder(order) : null,
      });
    }

    const order = await orders.findOne({ _id: orderId });
    const expired = session.status === "expired";

    return res.json({
      status: expired ? "expired" : "pending",
      message: expired
        ? "This checkout session has expired."
        : "Payment is still pending. If you completed payment, refresh in a moment.",
      order: order ? serializeOrder(order) : null,
    });
  } catch (error) {
    console.error("Failed to verify Stripe Checkout Session:", getStripeErrorDetails(error));
    return sendError(res, 502, "Unable to verify this payment right now.");
  }
});

/** POST /api/payments/cancel — customer cancelled on the Stripe checkout page. */
router.post("/cancel", verifyToken, requireCustomer, async (req, res) => {
  const orderId = toObjectId(req.body?.orderId);

  if (!orderId) {
    return sendError(res, 400, "Invalid order ID.");
  }

  const stripe = getStripeClient();

  if (!stripe) {
    return sendError(res, 503, "Online payments are not configured on the server yet.");
  }

  try {
    const order = await orders.findOne({ _id: orderId });

    if (!order || !order.userId.equals(req.user._id)) {
      return sendError(res, 404, "Order not found.");
    }

    if (order.paymentStatus === "paid") {
      return sendError(res, 409, "This order has already been paid.");
    }

    if (order.orderStatus === "cancelled") {
      return res.json({
        message: "This order is already cancelled.",
        order: serializeOrder(order),
      });
    }

    if (order.orderStatus !== "pending") {
      return sendError(res, 409, "This order can no longer be cancelled online.");
    }

    if (order.stripeSessionId) {
      try {
        const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);

        if (session.payment_status === "paid") {
          await finalizeOrderPaid(order._id, {
            sessionId: session.id,
            paymentIntentId: getStripeReferenceId(session.payment_intent),
          });
          return sendError(res, 409, "This order has already been paid.");
        }

        if (session.status === "open") {
          await stripe.checkout.sessions.expire(session.id);
        }
      } catch (error) {
        if (error?.code !== "resource_missing") {
          console.error(
            "Could not confirm Stripe session state before cancelling:",
            getStripeErrorDetails(error),
          );
          return sendError(
            res,
            502,
            "Could not confirm the payment status with Stripe. Please try again.",
          );
        }
      }
    }

    const cancelled = await cancelPendingOrder(order._id, {
      fromStatuses: ["pending"],
      note: "Payment cancelled by customer",
    });

    if (!cancelled) {
      return sendError(res, 409, "This order can no longer be cancelled. Refresh and try again.");
    }

    return res.json({
      message: "Payment cancelled and the order was closed.",
      order: serializeOrder(cancelled),
    });
  } catch (error) {
    console.error("Failed to cancel Stripe Checkout:", getStripeErrorDetails(error));
    return sendError(res, 502, "Unable to cancel this payment right now.");
  }
});

/** GET /api/payments — the customer's own payment history. */
router.get("/", verifyToken, requireCustomer, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = { userId: req.user._id };

  if (typeof req.query.status === "string" && req.query.status) {
    if (!PAYMENT_FILTERS.includes(req.query.status)) {
      return sendError(res, 400, "Invalid payment status filter.");
    }
    filter.status = req.query.status;
  }

  try {
    const [total, docs] = await Promise.all([
      payments.countDocuments(filter),
      payments.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    const orderIds = [...new Set(docs.map((payment) => String(payment.orderId)))].map(
      (id) => toObjectId(id),
    );
    const orderDocs = await orders
      .find(
        { _id: { $in: orderIds.filter(Boolean) } },
        { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, paymentStatus: 1 } },
      )
      .toArray();
    const orderMap = new Map(orderDocs.map((order) => [String(order._id), order]));

    return res.json({
      items: docs.map((payment) =>
        serializePayment({ ...payment, order: orderMap.get(String(payment.orderId)) }),
      ),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list payments:", error);
    return sendError(res, 500, "Unable to load your payments right now.");
  }
});

/** GET /api/payments/:id — owner customer or admin. */
router.get("/:id", verifyToken, async (req, res) => {
  const paymentId = toObjectId(req.params.id);

  if (!paymentId) {
    return sendError(res, 404, "Payment not found.");
  }

  try {
    const payment = await payments.findOne({ _id: paymentId });

    if (!payment) {
      return sendError(res, 404, "Payment not found.");
    }

    const isOwner = payment.userId.equals(req.user._id);
    if (!isOwner && req.user.role !== "admin") {
      return sendError(res, 404, "Payment not found.");
    }

    const order = await orders.findOne(
      { _id: payment.orderId },
      { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, paymentStatus: 1 } },
    );

    return res.json({ payment: serializePayment({ ...payment, order }) });
  } catch (error) {
    console.error("Failed to load payment:", error);
    return sendError(res, 500, "Unable to load this payment right now.");
  }
});

/**
 * POST /api/payments/webhook — Stripe webhook.
 * Mounted in index.js with express.raw() BEFORE the JSON parser so the raw
 * request body is available for signature verification.
 */
export async function handleStripeWebhook(req, res) {
  const stripe = getStripeClient();
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = req.headers["stripe-signature"];

  if (!stripe || !webhookSecret) {
    return res
      .status(503)
      .json({ message: "Stripe webhooks are not configured on the server." });
  }

  if (!Buffer.isBuffer(req.body) || typeof signature !== "string") {
    return res.status(400).json({ message: "Invalid Stripe webhook request." });
  }

  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
  } catch {
    return res.status(400).json({ message: "Invalid Stripe webhook signature." });
  }

  try {
    const claim = await claimStripeEvent(stripeEvents, event);
    if (claim.duplicate) {
      return res.json({ received: true });
    }
  } catch (error) {
    if (error?.code === 11000) {
      return res
        .status(500)
        .json({ message: "Stripe webhook processing is still in progress." });
    }

    console.error("Failed to record Stripe webhook:", getStripeErrorDetails(error));
    return res.status(500).json({ message: "Unable to process the Stripe webhook." });
  }

  try {
    const session = event.data.object;
    const sessionId = typeof session?.id === "string" ? session.id : null;
    const orderId = toObjectId(session?.metadata?.orderId);
    const paymentIntentId = getStripeReferenceId(session?.payment_intent);
    const now = new Date();

    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      if (sessionId && orderId && session.payment_status === "paid") {
        const order = await orders.findOne({ _id: orderId });

        if (!order) {
          console.warn("Ignoring Stripe session for an unknown order.");
        } else if (order.stripeSessionId && order.stripeSessionId !== sessionId) {
          // A newer session exists for this order. Never let a stale session
          // change the order; only record that this session was paid.
          console.warn("Ignoring a stale Stripe Checkout Session for an order.");
          await payments.updateOne(
            { stripeSessionId: sessionId },
            { $set: { status: "paid", paymentIntentId, updatedAt: now } },
          );
        } else {
          await finalizeOrderPaid(orderId, { sessionId, paymentIntentId });
        }
      }
    } else if (event.type === "checkout.session.async_payment_failed") {
      if (sessionId && orderId) {
        const order = await orders.findOne({ _id: orderId });

        if (order && order.stripeSessionId === sessionId && order.paymentStatus !== "paid") {
          await cancelPendingOrder(orderId, {
            fromStatuses: ["pending"],
            paymentStatus: "failed",
            note: "Payment failed",
          });
        }

        await payments.updateOne(
          { stripeSessionId: sessionId, status: "pending" },
          { $set: { status: "failed", paymentIntentId, updatedAt: now } },
        );
      }
    } else if (event.type === "checkout.session.expired") {
      if (sessionId && orderId) {
        const order = await orders.findOne({ _id: orderId });

        if (
          order &&
          order.stripeSessionId === sessionId &&
          order.paymentStatus !== "paid" &&
          order.orderStatus === "pending"
        ) {
          await cancelPendingOrder(orderId, {
            fromStatuses: ["pending"],
            note: "Checkout session expired",
          });
        }

        await payments.updateOne(
          { stripeSessionId: sessionId, status: "pending" },
          { $set: { status: "cancelled", updatedAt: now } },
        );
      }
    }

    await stripeEvents.updateOne(
      { _id: event.id },
      { $set: { status: "processed", processedAt: new Date() } },
    );

    return res.json({ received: true });
  } catch (error) {
    try {
      await stripeEvents.deleteOne({ _id: event.id, status: "processing" });
    } catch (cleanupError) {
      console.error(
        "Failed to clean up Stripe webhook state:",
        getStripeErrorDetails(cleanupError),
      );
    }

    console.error("Failed to process Stripe webhook:", getStripeErrorDetails(error));
    return res.status(500).json({ message: "Unable to process the Stripe webhook." });
  }
}

export default router;
