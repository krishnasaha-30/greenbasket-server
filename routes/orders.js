import { Router } from "express";

import { orders, stores, users } from "../db.js";
import { requireCustomer, verifyToken } from "../middleware/auth.js";
import {
  getAllowedTransitions,
  ORDER_STATUSES,
  validateShippingAddress,
  validateStatusTransition,
} from "../lib/orders.js";
import {
  cancelPendingOrder,
  createOrderFromCart,
} from "../lib/order-service.js";
import { getStripeClient, getStripeErrorDetails } from "../lib/stripe.js";
import {
  paginationMeta,
  parsePagination,
  sendError,
  toObjectId,
} from "../lib/validation.js";

const router = Router();

export function serializeOrder(order, { includeCustomer = false } = {}) {
  return {
    _id: order._id.toString(),
    orderNumber: order.orderNumber,
    userId: order.userId.toString(),
    storeId: order.storeId?.toString?.() ?? null,
    items: (order.items || []).map((item) => ({
      productId: item.productId.toString(),
      name: item.name,
      image: item.image || null,
      unit: item.unit,
      price: item.price,
      discountPrice: item.discountPrice ?? null,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    })),
    subtotal: order.subtotal,
    deliveryCharge: order.deliveryCharge,
    totalAmount: order.totalAmount,
    shippingAddress: order.shippingAddress,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    orderStatus: order.orderStatus,
    statusHistory: order.statusHistory || [],
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    paidAt: order.paidAt ?? null,
    cancelledAt: order.cancelledAt ?? null,
    ...(includeCustomer
      ? {
          customer: order.customer
            ? {
                name: order.customer.name ?? "",
                email: order.customer.email ?? "",
              }
            : null,
        }
      : {}),
  };
}

async function attachCustomers(orderDocs) {
  const userIds = [...new Set(orderDocs.map((order) => String(order.userId)))];
  const customerDocs = await users
    .find(
      { _id: { $in: orderDocs.map((order) => order.userId) } },
      { projection: { name: 1, email: 1 } },
    )
    .toArray();
  const customerMap = new Map(customerDocs.map((user) => [String(user._id), user]));
  void userIds;

  return orderDocs.map((order) => ({
    ...order,
    customer: customerMap.get(String(order.userId)) || null,
  }));
}

async function expireOpenStripeSession(order) {
  const stripe = getStripeClient();

  if (!stripe || !order.stripeSessionId) {
    return;
  }

  try {
    const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);

    if (session.status === "open") {
      await stripe.checkout.sessions.expire(order.stripeSessionId);
    }
  } catch (error) {
    // Expiring is best effort: the webhook still cleans up expired sessions.
    console.error("Could not expire Stripe Checkout Session:", getStripeErrorDetails(error));
  }
}

/** POST /api/orders — create an order from the cart and reserve stock. */
router.post("/", verifyToken, requireCustomer, async (req, res) => {
  const addressValidation = validateShippingAddress(req.body?.shippingAddress);

  if (addressValidation.error) {
    return sendError(res, 400, addressValidation.error);
  }

  try {
    const result = await createOrderFromCart(req.user, addressValidation.data);

    if (result.error) {
      return sendError(res, result.error.status, result.error.message);
    }

    return res.status(201).json({
      message: "Order created. Complete payment to confirm it.",
      order: serializeOrder(result.data.order),
    });
  } catch (error) {
    console.error("Failed to create order:", error);
    return sendError(res, 500, "Unable to place your order right now.");
  }
});

/** GET /api/orders — the signed-in customer's own orders. */
router.get("/", verifyToken, requireCustomer, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = { userId: req.user._id };

  if (typeof req.query.status === "string" && req.query.status) {
    if (!ORDER_STATUSES.includes(req.query.status)) {
      return sendError(res, 400, "Invalid order status filter.");
    }
    filter.orderStatus = req.query.status;
  }

  try {
    const [total, items] = await Promise.all([
      orders.countDocuments(filter),
      orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    return res.json({
      items: items.map((order) => serializeOrder(order)),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list orders:", error);
    return sendError(res, 500, "Unable to load your orders right now.");
  }
});

/** GET /api/orders/:id — owner customer, the order's store manager, or an admin. */
router.get("/:id", verifyToken, async (req, res) => {
  const orderId = toObjectId(req.params.id);

  if (!orderId) {
    return sendError(res, 404, "Order not found.");
  }

  try {
    const order = await orders.findOne({ _id: orderId });

    if (!order) {
      return sendError(res, 404, "Order not found.");
    }

    const role = req.user.role;
    let includeCustomer = false;

    if (role === "customer") {
      if (!order.userId.equals(req.user._id)) {
        return sendError(res, 404, "Order not found.");
      }
    } else if (role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });

      if (!store || !store._id.equals(order.storeId)) {
        return sendError(res, 403, "Forbidden");
      }
      includeCustomer = true;
    } else if (role === "admin") {
      includeCustomer = true;
    } else {
      return sendError(res, 403, "Forbidden");
    }

    let orderWithCustomer = order;

    if (includeCustomer) {
      const customer = await users.findOne(
        { _id: order.userId },
        { projection: { name: 1, email: 1 } },
      );
      orderWithCustomer = { ...order, customer };
    }

    return res.json({
      order: serializeOrder(orderWithCustomer, { includeCustomer }),
      allowedTransitions: getAllowedTransitions(role, order),
    });
  } catch (error) {
    console.error("Failed to load order:", error);
    return sendError(res, 500, "Unable to load this order right now.");
  }
});

/** PATCH /api/orders/:id/status — role-checked status transitions. */
router.patch("/:id/status", verifyToken, async (req, res) => {
  const orderId = toObjectId(req.params.id);
  const nextStatus = req.body?.status;

  if (!orderId) {
    return sendError(res, 404, "Order not found.");
  }

  if (typeof nextStatus !== "string") {
    return sendError(res, 400, "A valid order status is required.");
  }

  try {
    const order = await orders.findOne({ _id: orderId });

    if (!order) {
      return sendError(res, 404, "Order not found.");
    }

    const role = req.user.role;

    if (role === "customer") {
      if (!order.userId.equals(req.user._id)) {
        return sendError(res, 404, "Order not found.");
      }
    } else if (role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });

      if (!store || !store._id.equals(order.storeId)) {
        return sendError(res, 403, "Forbidden");
      }
    } else if (role !== "admin") {
      return sendError(res, 403, "Forbidden");
    }

    const validation = validateStatusTransition({
      role,
      from: order.orderStatus,
      to: nextStatus,
      paymentStatus: order.paymentStatus,
    });

    if (validation.error) {
      return sendError(res, 409, validation.error);
    }

    if (nextStatus === "cancelled") {
      // Make sure a still-open Stripe session cannot be paid afterwards.
      await expireOpenStripeSession(order);

      const labelledBy =
        role === "customer" ? "customer" : role === "manager" ? "store" : "admin";
      const cancelled = await cancelPendingOrder(order._id, {
        fromStatuses: [order.orderStatus],
        note: `Cancelled by ${labelledBy}`,
      });

      if (!cancelled) {
        return sendError(
          res,
          409,
          "This order can no longer be cancelled. Refresh the page to see its latest status.",
        );
      }

      const isOwnerCustomer = role === "customer";
      let orderWithCustomer = cancelled;

      if (!isOwnerCustomer) {
        const customer = await users.findOne(
          { _id: cancelled.userId },
          { projection: { name: 1, email: 1 } },
        );
        orderWithCustomer = { ...cancelled, customer };
      }

      return res.json({
        message: "Order cancelled.",
        order: serializeOrder(orderWithCustomer, { includeCustomer: !isOwnerCustomer }),
        allowedTransitions: getAllowedTransitions(role, cancelled),
      });
    }

    const now = new Date();
    const result = await orders.updateOne(
      { _id: order._id, orderStatus: order.orderStatus, paymentStatus: order.paymentStatus },
      {
        $set: { orderStatus: nextStatus, updatedAt: now },
        $push: {
          statusHistory: {
            status: nextStatus,
            at: now,
            note:
              role === "admin"
                ? "Status updated by admin"
                : "Status updated by store",
          },
        },
      },
    );

    if (result.modifiedCount === 0) {
      return sendError(
        res,
        409,
        "The order was updated by someone else. Refresh the page and try again.",
      );
    }

    const updated = await orders.findOne({ _id: order._id });

    return res.json({
      message: `Order marked as ${nextStatus}.`,
      order: serializeOrder(updated),
      allowedTransitions: getAllowedTransitions(role, updated),
    });
  } catch (error) {
    console.error("Failed to update order status:", error);
    return sendError(res, 500, "Unable to update this order right now.");
  }
});

export { attachCustomers, expireOpenStripeSession };
export default router;
