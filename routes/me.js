import { Router } from "express";

import { orders, stores, users } from "../db.js";
import { verifyToken } from "../middleware/auth.js";
import { isRecord, optionalString, sendError } from "../lib/validation.js";

const router = Router();

export function serializeUser(user) {
  return {
    id: user._id.toString(),
    name: user.name ?? "",
    email: user.email ?? "",
    image: user.image || null,
    role: user.role,
    status: user.status ?? "active",
    phone: user.phone ?? "",
    address: user.address ?? "",
    createdAt: user.createdAt ?? null,
  };
}

/** GET /api/me — profile of the signed-in user, plus store info for managers. */
router.get("/", verifyToken, async (req, res) => {
  try {
    const profile = serializeUser(req.user);

    if (req.user.role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });
      profile.store = store
        ? {
            _id: store._id.toString(),
            storeName: store.storeName,
            description: store.description ?? "",
            location: store.location ?? "",
            image: store.image || null,
            status: store.status,
          }
        : null;
    }

    return res.json({ user: profile });
  } catch (error) {
    console.error("Failed to load profile:", error);
    return sendError(res, 500, "Unable to load your profile right now.");
  }
});

/** GET /api/me/overview — live statistics for the signed-in customer's dashboard. */
router.get("/overview", verifyToken, async (req, res) => {
  try {
    const userId = req.user._id;

    const [
      totalOrders,
      pendingOrders,
      activeOrders,
      completedOrders,
      cancelledOrders,
      spendingResult,
      recentOrders,
    ] = await Promise.all([
      orders.countDocuments({ userId }),
      orders.countDocuments({ userId, orderStatus: "pending" }),
      orders.countDocuments({
        userId,
        orderStatus: { $in: ["confirmed", "processing", "shipped"] },
      }),
      orders.countDocuments({ userId, orderStatus: "delivered" }),
      orders.countDocuments({ userId, orderStatus: "cancelled" }),
      orders
        .aggregate([
          { $match: { userId, paymentStatus: "paid" } },
          {
            $group: {
              _id: null,
              total: { $sum: "$totalAmount" },
              orders: { $sum: 1 },
            },
          },
        ])
        .toArray(),
      orders
        .find(
          { userId },
          {
            projection: {
              orderNumber: 1,
              orderStatus: 1,
              paymentStatus: 1,
              totalAmount: 1,
              items: 1,
              createdAt: 1,
            },
          },
        )
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    return res.json({
      stats: {
        totalOrders,
        pendingOrders,
        activeOrders,
        completedOrders,
        cancelledOrders,
        totalSpent: Math.round((spendingResult[0]?.total ?? 0) * 100) / 100,
        pendingPayments: pendingOrders,
      },
      recentOrders: recentOrders.map((order) => ({
        _id: order._id.toString(),
        orderNumber: order.orderNumber,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        itemCount: (order.items || []).reduce((sum, item) => sum + (item.quantity || 0), 0),
        createdAt: order.createdAt,
      })),
    });
  } catch (error) {
    console.error("Failed to load customer overview:", error);
    return sendError(res, 500, "Unable to load your dashboard right now.");
  }
});

/** PATCH /api/me/profile — update name, phone and delivery address. */
router.patch("/profile", verifyToken, async (req, res) => {
  if (!isRecord(req.body)) {
    return sendError(res, 400, "Invalid request body.");
  }

  const updates = {};

  if (req.body.name !== undefined) {
    const name = optionalString(req.body.name, 80);
    if (name === null || name.length < 2) {
      return sendError(res, 400, "Name must be between 2 and 80 characters.");
    }
    updates.name = name;
  }

  if (req.body.phone !== undefined) {
    const phone = optionalString(req.body.phone, 20);
    if (phone === null || (phone !== "" && !/^[0-9+\-\s()]{7,20}$/.test(phone))) {
      return sendError(res, 400, "Enter a valid phone number.");
    }
    updates.phone = phone;
  }

  if (req.body.address !== undefined) {
    const address = optionalString(req.body.address, 300);
    if (address === null) {
      return sendError(res, 400, "Address must be 300 characters or fewer.");
    }
    updates.address = address;
  }

  if (Object.keys(updates).length === 0) {
    return sendError(res, 400, "No changes were provided.");
  }

  try {
    await users.updateOne(
      { _id: req.user._id },
      { $set: { ...updates, updatedAt: new Date() } },
    );

    const updated = await users.findOne({ _id: req.user._id });
    return res.json({ message: "Profile updated.", user: serializeUser(updated) });
  } catch (error) {
    console.error("Failed to update profile:", error);
    return sendError(res, 500, "Unable to update your profile right now.");
  }
});

export default router;
