import { Router } from "express";

import { orders, products, stores, users } from "../db.js";
import { requireManager, verifyToken } from "../middleware/auth.js";
import { ORDER_STATUSES } from "../lib/orders.js";
import { queryProducts } from "./products.js";
import { attachCustomers, serializeOrder } from "./orders.js";
import {
  escapeRegex,
  paginationMeta,
  parsePagination,
  sendError,
  toObjectId,
} from "../lib/validation.js";

const router = Router();

router.use(verifyToken, requireManager);

async function loadOwnStore(req) {
  return stores.findOne({ managerId: req.user._id });
}

function serializeStore(store) {
  return {
    _id: store._id.toString(),
    storeName: store.storeName,
    description: store.description ?? "",
    location: store.location ?? "",
    image: store.image || null,
    status: store.status,
    createdAt: store.createdAt,
  };
}

/** GET /api/manager/store — the manager's own store (or null). */
router.get("/store", async (req, res) => {
  try {
    const store = await loadOwnStore(req);
    return res.json({ store: store ? serializeStore(store) : null });
  } catch (error) {
    console.error("Failed to load manager store:", error);
    return sendError(res, 500, "Unable to load your store right now.");
  }
});

/** GET /api/manager/analytics — live statistics for the manager's store. */
router.get("/analytics", async (req, res) => {
  try {
    const store = await loadOwnStore(req);

    if (!store) {
      return res.json({
        store: null,
        stats: {
          totalProducts: 0,
          activeProducts: 0,
          outOfStock: 0,
          lowStock: 0,
          totalOrders: 0,
          activeOrders: 0,
          deliveredOrders: 0,
          cancelledOrders: 0,
          revenue: 0,
        },
        recentOrders: [],
        topProducts: [],
      });
    }

    const storeId = store._id;

    const [
      totalProducts,
      activeProducts,
      outOfStock,
      lowStock,
      totalOrders,
      activeOrders,
      deliveredOrders,
      cancelledOrders,
      revenueResult,
      recentOrderDocs,
      topProductDocs,
    ] = await Promise.all([
      products.countDocuments({ storeId }),
      products.countDocuments({ storeId, status: "active" }),
      products.countDocuments({ storeId, status: "active", stock: 0 }),
      products.countDocuments({ storeId, status: "active", stock: { $gt: 0, $lte: 10 } }),
      orders.countDocuments({ storeId }),
      orders.countDocuments({
        storeId,
        orderStatus: { $in: ["pending", "confirmed", "processing"] },
      }),
      orders.countDocuments({ storeId, orderStatus: "delivered" }),
      orders.countDocuments({ storeId, orderStatus: "cancelled" }),
      orders
        .aggregate([
          { $match: { storeId, paymentStatus: "paid" } },
          { $group: { _id: null, revenue: { $sum: "$totalAmount" } } },
        ])
        .toArray(),
      orders.find({ storeId }).sort({ createdAt: -1 }).limit(5).toArray(),
      products
        .find(
          { storeId },
          {
            projection: {
              name: 1,
              image: 1,
              unit: 1,
              stock: 1,
              sold: 1,
              status: 1,
              effectivePrice: 1,
              price: 1,
            },
          },
        )
        .sort({ sold: -1, createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const ordersWithCustomers = await attachCustomers(recentOrderDocs);

    return res.json({
      store: serializeStore(store),
      stats: {
        totalProducts,
        activeProducts,
        outOfStock,
        lowStock,
        totalOrders,
        activeOrders,
        deliveredOrders,
        cancelledOrders,
        revenue: Math.round((revenueResult[0]?.revenue ?? 0) * 100) / 100,
      },
      recentOrders: ordersWithCustomers.map((order) =>
        serializeOrder(order, { includeCustomer: true }),
      ),
      topProducts: topProductDocs.map((product) => ({
        _id: product._id.toString(),
        name: product.name,
        image: product.image || null,
        unit: product.unit,
        stock: product.stock ?? 0,
        sold: product.sold ?? 0,
        status: product.status,
        effectivePrice: product.effectivePrice,
        price: product.price,
      })),
    });
  } catch (error) {
    console.error("Failed to load manager analytics:", error);
    return sendError(res, 500, "Unable to load your store statistics right now.");
  }
});

/** GET /api/manager/products — products that belong to the manager's store. */
router.get("/products", async (req, res) => {
  try {
    const store = await loadOwnStore(req);

    if (!store) {
      return res.json({
        store: null,
        items: [],
        pagination: paginationMeta({ page: 1, limit: 12, total: 0 }),
        sort: "newest",
      });
    }

    const query = {
      ...req.query,
      storeId: store._id.toString(),
    };
    // Managers may filter by active/inactive but never see other stores.
    if (query.status !== "active" && query.status !== "inactive") {
      delete query.status;
    }

    const result = await queryProducts(query, { publicOnly: false });
    return res.json({ store: serializeStore(store), ...result });
  } catch (error) {
    console.error("Failed to load manager products:", error);
    return sendError(res, 500, "Unable to load your products right now.");
  }
});

/** GET /api/manager/products/:id — a single product from the manager's store. */
router.get("/products/:id", async (req, res) => {
  const productId = toObjectId(req.params.id);

  if (!productId) {
    return sendError(res, 404, "Product not found.");
  }

  try {
    const store = await loadOwnStore(req);

    if (!store) {
      return sendError(res, 404, "You do not have a store yet.");
    }

    const product = await products.findOne({ _id: productId, storeId: store._id });

    if (!product) {
      return sendError(res, 404, "Product not found.");
    }

    return res.json({
      product: {
        _id: product._id.toString(),
        name: product.name,
        description: product.description ?? "",
        price: product.price,
        discountPrice: product.discountPrice ?? null,
        effectivePrice: product.effectivePrice,
        stock: product.stock,
        unit: product.unit,
        image: product.image || null,
        categoryId: product.categoryId.toString(),
        status: product.status,
        sold: product.sold ?? 0,
      },
    });
  } catch (error) {
    console.error("Failed to load manager product:", error);
    return sendError(res, 500, "Unable to load this product right now.");
  }
});

/** GET /api/manager/orders — orders placed for the manager's store. */
router.get("/orders", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, {
    defaultLimit: 10,
    maxLimit: 50,
  });

  try {
    const store = await loadOwnStore(req);

    if (!store) {
      return res.json({
        store: null,
        items: [],
        pagination: paginationMeta({ page, limit, total: 0 }),
      });
    }

    const filter = { storeId: store._id };

    if (typeof req.query.status === "string" && req.query.status) {
      if (!ORDER_STATUSES.includes(req.query.status)) {
        return sendError(res, 400, "Invalid order status filter.");
      }
      filter.orderStatus = req.query.status;
    }

    if (typeof req.query.search === "string" && req.query.search.trim()) {
      filter.orderNumber = new RegExp(
        escapeRegex(req.query.search.trim().slice(0, 60)),
        "i",
      );
    }

    const [total, docs] = await Promise.all([
      orders.countDocuments(filter),
      orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);

    const withCustomers = await attachCustomers(docs);

    return res.json({
      store: serializeStore(store),
      items: withCustomers.map((order) =>
        serializeOrder(order, { includeCustomer: true }),
      ),
      pagination: paginationMeta({ page, limit, total }),
    });
  } catch (error) {
    console.error("Failed to load manager orders:", error);
    return sendError(res, 500, "Unable to load your orders right now.");
  }
});

export default router;
