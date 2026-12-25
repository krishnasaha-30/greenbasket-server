import { Router } from "express";

import { products, stores, users } from "../db.js";
import {
  requireAdmin,
  requireManager,
  requireManagerOrAdmin,
  verifyToken,
} from "../middleware/auth.js";
import { STORE_STATUSES, validateStoreInput } from "../lib/catalog.js";
import { isRecord, sendError, toObjectId } from "../lib/validation.js";

const router = Router();

function serializeStore(store, extra = {}) {
  return {
    _id: store._id.toString(),
    storeName: store.storeName,
    description: store.description ?? "",
    location: store.location ?? "",
    image: store.image || null,
    status: store.status,
    createdAt: store.createdAt,
    ...extra,
  };
}

/** GET /api/stores — approved stores open for business. */
router.get("/", async (_req, res) => {
  try {
    const items = await stores
      .aggregate([
        { $match: { status: "approved" } },
        { $sort: { storeName: 1 } },
        {
          $lookup: {
            from: "products",
            let: { storeId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$storeId", "$$storeId"] },
                      { $eq: ["$status", "active"] },
                    ],
                  },
                },
              },
              { $count: "value" },
            ],
            as: "counts",
          },
        },
        {
          $addFields: {
            productCount: { $ifNull: [{ $arrayElemAt: ["$counts.value", 0] }, 0] },
          },
        },
        { $project: { counts: 0, managerId: 0 } },
      ])
      .toArray();

    return res.json({
      items: items.map((store) =>
        serializeStore(store, { productCount: store.productCount ?? 0 }),
      ),
    });
  } catch (error) {
    console.error("Failed to list stores:", error);
    return sendError(res, 500, "Unable to load stores right now.");
  }
});

/** GET /api/stores/:id — public profile of an approved store. */
router.get("/:id", async (req, res) => {
  const storeId = toObjectId(req.params.id);

  if (!storeId) {
    return sendError(res, 404, "Store not found.");
  }

  try {
    const store = await stores.findOne({ _id: storeId, status: "approved" });

    if (!store) {
      return sendError(res, 404, "Store not found.");
    }

    const manager = await users.findOne(
      { _id: store.managerId },
      { projection: { name: 1 } },
    );
    const productCount = await products.countDocuments({
      storeId: store._id,
      status: "active",
    });

    return res.json({
      store: serializeStore(store, {
        managerName: manager?.name ?? "",
        productCount,
      }),
    });
  } catch (error) {
    console.error("Failed to load store:", error);
    return sendError(res, 500, "Unable to load this store right now.");
  }
});

/** POST /api/stores — a store manager registers their own store (pending review). */
router.post("/", verifyToken, requireManager, async (req, res) => {
  const validation = validateStoreInput(req.body);

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  try {
    const existing = await stores.findOne({ managerId: req.user._id });

    if (existing) {
      return sendError(res, 409, "You already manage a store.");
    }

    const now = new Date();
    const result = await stores.insertOne({
      managerId: req.user._id,
      ...validation.data,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });

    return res.status(201).json({
      message: "Store submitted for review. An admin will approve it shortly.",
      storeId: result.insertedId.toString(),
    });
  } catch (error) {
    if (error?.code === 11000) {
      return sendError(res, 409, "You already manage a store.");
    }
    console.error("Failed to create store:", error);
    return sendError(res, 500, "Unable to create your store right now.");
  }
});

/** PATCH /api/stores/:id — owner manager edits store details; admin may change status. */
router.patch("/:id", verifyToken, requireManagerOrAdmin, async (req, res) => {
  const storeId = toObjectId(req.params.id);

  if (!storeId) {
    return sendError(res, 404, "Store not found.");
  }

  const validation = validateStoreInput(req.body, { partial: true });

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  const updates = { ...validation.data };

  try {
    const store = await stores.findOne({ _id: storeId });

    if (!store) {
      return sendError(res, 404, "Store not found.");
    }

    if (req.user.role === "manager") {
      if (!store.managerId.equals(req.user._id)) {
        return sendError(res, 403, "You can only edit your own store.");
      }
      // Managers cannot approve or suspend their own store.
      delete updates.status;
      // A suspended / rejected store keeps its details editable but stays hidden.
      if (store.status === "rejected") {
        updates.status = "pending";
      }
    } else if (isRecord(req.body) && req.body.status !== undefined) {
      if (!STORE_STATUSES.includes(req.body.status)) {
        return sendError(res, 400, "Invalid store status.");
      }
      updates.status = req.body.status;
    }

    if (Object.keys(updates).length === 0) {
      return sendError(res, 400, "No changes were provided.");
    }

    await stores.updateOne(
      { _id: storeId },
      { $set: { ...updates, updatedAt: new Date() } },
    );

    return res.json({ message: "Store updated." });
  } catch (error) {
    console.error("Failed to update store:", error);
    return sendError(res, 500, "Unable to update this store right now.");
  }
});

/** DELETE /api/stores/:id — admin only; blocked while the store has products. */
router.delete("/:id", verifyToken, requireAdmin, async (req, res) => {
  const storeId = toObjectId(req.params.id);

  if (!storeId) {
    return sendError(res, 404, "Store not found.");
  }

  try {
    const store = await stores.findOne({ _id: storeId });

    if (!store) {
      return sendError(res, 404, "Store not found.");
    }

    const productCount = await products.countDocuments({ storeId: store._id });

    if (productCount > 0) {
      return sendError(
        res,
        409,
        `This store still has ${productCount} product(s). Remove them before deleting the store.`,
      );
    }

    await stores.deleteOne({ _id: storeId });

    return res.json({ message: "Store deleted." });
  } catch (error) {
    console.error("Failed to delete store:", error);
    return sendError(res, 500, "Unable to delete this store right now.");
  }
});

export default router;
