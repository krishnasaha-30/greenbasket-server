import { Router } from "express";

import { categories, orders, payments, products, stores, users } from "../db.js";
import { requireAdmin, verifyToken } from "../middleware/auth.js";
import { STORE_STATUSES } from "../lib/catalog.js";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "../lib/orders.js";
import { escapeRegex, paginationMeta, parsePagination, sendError, toObjectId } from "../lib/validation.js";
import { attachCustomers, serializeOrder } from "./orders.js";
import { serializePayment } from "./payments.js";
import { queryProducts } from "./products.js";
import { serializeUser } from "./me.js";

const router = Router();

router.use(verifyToken, requireAdmin);

const USER_ROLES = ["customer", "manager", "admin"];
const USER_STATUSES = ["active", "blocked"];
const PAYMENT_STATUS_FILTERS = ["pending", "paid", "failed", "cancelled"];
void PAYMENT_STATUSES;

function lastSixMonthKeys() {
  const keys = [];
  const now = new Date();

  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    keys.push(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`);
  }

  return keys;
}

/** GET /api/admin/analytics — marketplace-wide numbers for the admin dashboard. */
router.get("/analytics", async (_req, res) => {
  try {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5, 1);
    sixMonthsAgo.setHours(0, 0, 0, 0);

    const [
      totalUsers,
      customers,
      managers,
      admins,
      blockedUsers,
      totalStores,
      approvedStores,
      pendingStores,
      totalProducts,
      activeProducts,
      outOfStock,
      totalOrders,
      pendingOrders,
      deliveredOrders,
      cancelledOrders,
      ordersByStatusResult,
      revenueResult,
      paidOrders,
      paymentsByStatusResult,
      revenueByMonthResult,
      recentOrderDocs,
      topCategoryResult,
    ] = await Promise.all([
      users.countDocuments({}),
      users.countDocuments({ role: "customer" }),
      users.countDocuments({ role: "manager" }),
      users.countDocuments({ role: "admin" }),
      users.countDocuments({ status: "blocked" }),
      stores.countDocuments({}),
      stores.countDocuments({ status: "approved" }),
      stores.countDocuments({ status: "pending" }),
      products.countDocuments({}),
      products.countDocuments({ status: "active" }),
      products.countDocuments({ stock: 0 }),
      orders.countDocuments({}),
      orders.countDocuments({ orderStatus: "pending" }),
      orders.countDocuments({ orderStatus: "delivered" }),
      orders.countDocuments({ orderStatus: "cancelled" }),
      orders
        .aggregate([{ $group: { _id: "$orderStatus", count: { $sum: 1 } } }])
        .toArray(),
      orders
        .aggregate([
          { $match: { paymentStatus: "paid" } },
          { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
        ])
        .toArray(),
      orders.countDocuments({ paymentStatus: "paid" }),
      payments
        .aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }])
        .toArray(),
      orders
        .aggregate([
          {
            $match: {
              paymentStatus: "paid",
              paidAt: { $gte: sixMonthsAgo },
            },
          },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } },
              revenue: { $sum: "$totalAmount" },
              orders: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .toArray(),
      orders.find({}).sort({ createdAt: -1 }).limit(5).toArray(),
      orders
        .aggregate([
          { $match: { paymentStatus: "paid" } },
          { $unwind: "$items" },
          {
            $group: {
              _id: "$items.productId",
              name: { $first: "$items.name" },
              quantity: { $sum: "$items.quantity" },
              revenue: { $sum: "$items.lineTotal" },
            },
          },
          { $sort: { quantity: -1 } },
          { $limit: 5 },
        ])
        .toArray(),
    ]);

    const ordersByStatus = Object.fromEntries(ORDER_STATUSES.map((status) => [status, 0]));
    for (const row of ordersByStatusResult) {
      if (row._id in ordersByStatus) {
        ordersByStatus[row._id] = row.count;
      }
    }

    const paymentsByStatus = Object.fromEntries(
      ["pending", "paid", "failed", "cancelled"].map((status) => [status, 0]),
    );
    for (const row of paymentsByStatusResult) {
      if (row._id in paymentsByStatus) {
        paymentsByStatus[row._id] = row.count;
      }
    }

    const revenueMap = new Map(revenueByMonthResult.map((row) => [row._id, row]));
    const revenueByMonth = lastSixMonthKeys().map((month) => ({
      month,
      revenue: revenueMap.get(month)?.revenue ?? 0,
      orders: revenueMap.get(month)?.orders ?? 0,
    }));

    const recentOrders = await attachCustomers(recentOrderDocs);
    const storeDocs = await stores
      .find(
        { _id: { $in: recentOrders.map((order) => order.storeId) } },
        { projection: { storeName: 1 } },
      )
      .toArray();
    const storeMap = new Map(storeDocs.map((store) => [String(store._id), store.storeName]));

    return res.json({
      users: { total: totalUsers, customers, managers, admins, blocked: blockedUsers },
      stores: { total: totalStores, approved: approvedStores, pending: pendingStores },
      products: { total: totalProducts, active: activeProducts, outOfStock },
      orders: {
        total: totalOrders,
        pending: pendingOrders,
        delivered: deliveredOrders,
        cancelled: cancelledOrders,
        byStatus: ordersByStatus,
      },
      revenue: {
        total: Math.round((revenueResult[0]?.revenue ?? 0) * 100) / 100,
        paidOrders,
        byMonth: revenueByMonth,
      },
      payments: { byStatus: paymentsByStatus },
      topProducts: topCategoryResult.map((item) => ({
        productId: item._id?.toString?.() ?? null,
        name: item.name,
        quantity: item.quantity,
        revenue: Math.round(item.revenue * 100) / 100,
      })),
      recentOrders: recentOrders.map((order) => ({
        ...serializeOrder(order, { includeCustomer: true }),
        storeName: storeMap.get(String(order.storeId)) ?? "",
      })),
    });
  } catch (error) {
    console.error("Failed to load admin analytics:", error);
    return sendError(res, 500, "Unable to load marketplace analytics right now.");
  }
});

/** GET /api/admin/users — search, role/status filters and pagination. */
router.get("/users", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = {};

  if (typeof req.query.role === "string" && req.query.role) {
    if (!USER_ROLES.includes(req.query.role)) {
      return sendError(res, 400, "Invalid role filter.");
    }
    filter.role = req.query.role;
  }

  if (typeof req.query.status === "string" && req.query.status) {
    if (!USER_STATUSES.includes(req.query.status)) {
      return sendError(res, 400, "Invalid status filter.");
    }
    filter.status = req.query.status;
  }

  if (typeof req.query.search === "string" && req.query.search.trim()) {
    const regex = new RegExp(escapeRegex(req.query.search.trim().slice(0, 80)), "i");
    filter.$or = [{ name: regex }, { email: regex }];
  }

  try {
    const [total, docs] = await Promise.all([
      users.countDocuments(filter),
      users
        .aggregate([
          { $match: filter },
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: "stores",
              localField: "_id",
              foreignField: "managerId",
              as: "storeDocs",
            },
          },
          {
            $addFields: {
              storeDoc: { $arrayElemAt: ["$storeDocs", 0] },
            },
          },
        ])
        .toArray(),
    ]);

    return res.json({
      items: docs.map((doc) => ({
        ...serializeUser(doc),
        store: doc.storeDoc
          ? {
              _id: doc.storeDoc._id.toString(),
              storeName: doc.storeDoc.storeName,
              status: doc.storeDoc.status,
            }
          : null,
      })),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list users:", error);
    return sendError(res, 500, "Unable to load users right now.");
  }
});

/** PATCH /api/admin/users/:id/role — promote/demote a user. */
router.patch("/users/:id/role", async (req, res) => {
  const userId = toObjectId(req.params.id);
  const role = req.body?.role;

  if (!userId) {
    return sendError(res, 404, "User not found.");
  }

  if (!USER_ROLES.includes(role)) {
    return sendError(res, 400, "Choose a valid role.");
  }

  if (userId.equals(req.user._id)) {
    return sendError(res, 400, "You cannot change your own role.");
  }

  try {
    const user = await users.findOne({ _id: userId });

    if (!user) {
      return sendError(res, 404, "User not found.");
    }

    if (user.role === role) {
      return sendError(res, 400, "This user already has that role.");
    }

    if (user.role === "admin") {
      return sendError(res, 400, "Admin accounts cannot be demoted from this dashboard.");
    }

    if (user.role === "manager" && role !== "manager") {
      const store = await stores.findOne({ managerId: user._id }, { projection: { _id: 1 } });

      if (store) {
        return sendError(
          res,
          409,
          "This manager still owns a store. Remove their products and store before changing the role.",
        );
      }
    }

    await users.updateOne(
      { _id: userId },
      { $set: { role, updatedAt: new Date() } },
    );

    return res.json({ message: `Role updated to ${role}.` });
  } catch (error) {
    console.error("Failed to update user role:", error);
    return sendError(res, 500, "Unable to update this user's role right now.");
  }
});

/** PATCH /api/admin/users/:id/status — block or unblock a user. */
router.patch("/users/:id/status", async (req, res) => {
  const userId = toObjectId(req.params.id);
  const status = req.body?.status;

  if (!userId) {
    return sendError(res, 404, "User not found.");
  }

  if (!USER_STATUSES.includes(status)) {
    return sendError(res, 400, "Choose a valid account status.");
  }

  if (userId.equals(req.user._id)) {
    return sendError(res, 400, "You cannot change your own account status.");
  }

  try {
    const user = await users.findOne({ _id: userId });

    if (!user) {
      return sendError(res, 404, "User not found.");
    }

    if (user.role === "admin") {
      return sendError(res, 400, "Admin accounts cannot be blocked.");
    }

    await users.updateOne(
      { _id: userId },
      { $set: { status, updatedAt: new Date() } },
    );

    return res.json({
      message: status === "blocked" ? "Account blocked." : "Account reactivated.",
    });
  } catch (error) {
    console.error("Failed to update user status:", error);
    return sendError(res, 500, "Unable to update this account right now.");
  }
});

/** GET /api/admin/stores — all stores with their manager and product count. */
router.get("/stores", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = {};

  if (typeof req.query.status === "string" && req.query.status) {
    if (!STORE_STATUSES.includes(req.query.status)) {
      return sendError(res, 400, "Invalid store status filter.");
    }
    filter.status = req.query.status;
  }

  if (typeof req.query.search === "string" && req.query.search.trim()) {
    const regex = new RegExp(escapeRegex(req.query.search.trim().slice(0, 80)), "i");
    filter.$or = [{ storeName: regex }, { location: regex }];
  }

  try {
    const [total, docs] = await Promise.all([
      stores.countDocuments(filter),
      stores
        .aggregate([
          { $match: filter },
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: "user",
              localField: "managerId",
              foreignField: "_id",
              as: "managerDocs",
            },
          },
          {
            $lookup: {
              from: "products",
              localField: "_id",
              foreignField: "storeId",
              as: "productDocs",
            },
          },
          {
            $addFields: {
              manager: { $arrayElemAt: ["$managerDocs", 0] },
              productCount: { $size: "$productDocs" },
            },
          },
          {
            $project: {
              managerDocs: 0,
              productDocs: 0,
              "manager.password": 0,
            },
          },
        ])
        .toArray(),
    ]);

    return res.json({
      items: docs.map((store) => ({
        _id: store._id.toString(),
        storeName: store.storeName,
        description: store.description ?? "",
        location: store.location ?? "",
        image: store.image || null,
        status: store.status,
        createdAt: store.createdAt,
        productCount: store.productCount ?? 0,
        manager: store.manager
          ? {
              _id: store.manager._id.toString(),
              name: store.manager.name ?? "",
              email: store.manager.email ?? "",
            }
          : null,
      })),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list stores:", error);
    return sendError(res, 500, "Unable to load stores right now.");
  }
});

/** PATCH /api/admin/stores/:id/status — approve, reject or suspend a store. */
router.patch("/stores/:id/status", async (req, res) => {
  const storeId = toObjectId(req.params.id);
  const status = req.body?.status;

  if (!storeId) {
    return sendError(res, 404, "Store not found.");
  }

  if (!STORE_STATUSES.includes(status)) {
    return sendError(res, 400, "Choose a valid store status.");
  }

  try {
    const store = await stores.findOne({ _id: storeId });

    if (!store) {
      return sendError(res, 404, "Store not found.");
    }

    await stores.updateOne(
      { _id: storeId },
      { $set: { status, updatedAt: new Date() } },
    );

    return res.json({ message: `Store status set to ${status}.` });
  } catch (error) {
    console.error("Failed to update store status:", error);
    return sendError(res, 500, "Unable to update this store right now.");
  }
});

/** GET /api/admin/products — every product, including inactive ones. */
router.get("/products", async (req, res) => {
  try {
    const result = await queryProducts(req.query, { publicOnly: false, maxLimit: 100 });
    return res.json(result);
  } catch (error) {
    console.error("Failed to list admin products:", error);
    return sendError(res, 500, "Unable to load products right now.");
  }
});

/** GET /api/admin/orders — all orders with customer and store names. */
router.get("/orders", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = {};

  if (typeof req.query.status === "string" && req.query.status) {
    if (!ORDER_STATUSES.includes(req.query.status)) {
      return sendError(res, 400, "Invalid order status filter.");
    }
    filter.orderStatus = req.query.status;
  }

  if (typeof req.query.paymentStatus === "string" && req.query.paymentStatus) {
    if (!PAYMENT_STATUS_FILTERS.includes(req.query.paymentStatus)) {
      return sendError(res, 400, "Invalid payment status filter.");
    }
    filter.paymentStatus = req.query.paymentStatus;
  }

  if (typeof req.query.search === "string" && req.query.search.trim()) {
    filter.orderNumber = new RegExp(
      escapeRegex(req.query.search.trim().slice(0, 60)),
      "i",
    );
  }

  try {
    const [total, docs] = await Promise.all([
      orders.countDocuments(filter),
      orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    const withCustomers = await attachCustomers(docs);
    const storeDocs = await stores
      .find(
        { _id: { $in: docs.map((order) => order.storeId) } },
        { projection: { storeName: 1 } },
      )
      .toArray();
    const storeMap = new Map(storeDocs.map((store) => [String(store._id), store.storeName]));

    return res.json({
      items: withCustomers.map((order) => ({
        ...serializeOrder(order, { includeCustomer: true }),
        storeName: storeMap.get(String(order.storeId)) ?? "",
      })),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list admin orders:", error);
    return sendError(res, 500, "Unable to load orders right now.");
  }
});

/** GET /api/admin/payments — every payment attempt with order and customer. */
router.get("/payments", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  const filter = {};

  if (typeof req.query.status === "string" && req.query.status) {
    if (!PAYMENT_STATUS_FILTERS.includes(req.query.status)) {
      return sendError(res, 400, "Invalid payment status filter.");
    }
    filter.status = req.query.status;
  }

  try {
    if (typeof req.query.search === "string" && req.query.search.trim()) {
      const regex = new RegExp(escapeRegex(req.query.search.trim().slice(0, 80)), "i");
      const matchingOrders = await orders
        .find({ orderNumber: regex }, { projection: { _id: 1 } })
        .limit(100)
        .toArray();

      filter.$or = [
        { stripeSessionId: regex },
        { paymentIntentId: regex },
        ...(matchingOrders.length > 0
          ? [{ orderId: { $in: matchingOrders.map((order) => order._id) } }]
          : []),
      ];
    }

    const [total, docs] = await Promise.all([
      payments.countDocuments(filter),
      payments.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    const orderDocs = await orders
      .find(
        { _id: { $in: docs.map((payment) => payment.orderId) } },
        { projection: { orderNumber: 1, orderStatus: 1, totalAmount: 1, paymentStatus: 1 } },
      )
      .toArray();
    const orderMap = new Map(orderDocs.map((order) => [String(order._id), order]));

    const userDocs = await users
      .find(
        { _id: { $in: docs.map((payment) => payment.userId) } },
        { projection: { name: 1, email: 1 } },
      )
      .toArray();
    const userMap = new Map(userDocs.map((user) => [String(user._id), user]));

    return res.json({
      items: docs.map((payment) => {
        const order = orderMap.get(String(payment.orderId));
        const customer = userMap.get(String(payment.userId));
        return {
          ...serializePayment({ ...payment, order }),
          customer: customer
            ? { name: customer.name ?? "", email: customer.email ?? "" }
            : null,
        };
      }),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to list admin payments:", error);
    return sendError(res, 500, "Unable to load payments right now.");
  }
});

/** GET /api/admin/categories — all categories (active and inactive). */
router.get("/categories", async (_req, res) => {
  try {
    const docs = await categories.find({}).sort({ name: 1 }).toArray();
    const counts = await Promise.all(
      docs.map((category) => products.countDocuments({ categoryId: category._id })),
    );

    return res.json({
      items: docs.map((category, index) => ({
        _id: category._id.toString(),
        name: category.name,
        slug: category.slug,
        description: category.description ?? "",
        image: category.image || null,
        status: category.status,
        productCount: counts[index],
        createdAt: category.createdAt,
      })),
    });
  } catch (error) {
    console.error("Failed to list admin categories:", error);
    return sendError(res, 500, "Unable to load categories right now.");
  }
});

export default router;
