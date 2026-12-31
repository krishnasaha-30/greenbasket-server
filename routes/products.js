import { Router } from "express";

import { carts, categories, products, stores } from "../db.js";
import {
  requireManager,
  requireManagerOrAdmin,
  verifyToken,
} from "../middleware/auth.js";
import {
  applyDerivedProductFields,
  serializeProductCard,
  serializeProductDetail,
  validateProductInput,
} from "../lib/catalog.js";
import { getDiscountPercent, getEffectivePrice } from "../lib/pricing.js";
import {
  escapeRegex,
  paginationMeta,
  parseNumber,
  parsePagination,
  sendError,
  toObjectId,
} from "../lib/validation.js";

const router = Router();

const SORT_OPTIONS = {
  newest: { createdAt: -1 },
  price_asc: { effectivePrice: 1, createdAt: -1 },
  price_desc: { effectivePrice: -1, createdAt: -1 },
  popular: { sold: -1, createdAt: -1 },
  discount: { discountPercent: -1, createdAt: -1 },
  name_asc: { name: 1 },
};

async function resolveCategoryFilter(value) {
  if (typeof value !== "string" || !value.trim()) {
    return { category: null };
  }

  const trimmed = value.trim().toLowerCase();
  const byId = toObjectId(trimmed);
  const category = byId
    ? await categories.findOne({ _id: byId })
    : await categories.findOne({ slug: trimmed });

  return { category };
}

/**
 * Builds the MongoDB filter for a product query. Used by the public shop API
 * and (with publicOnly = false) by the admin product listing.
 *
 * Customers only ever see products whose store is approved, whose own status
 * is active AND whose category is active. Deactivating a category therefore
 * hides all of its products from the shop, search, cart and checkout without
 * touching the products themselves.
 */
export async function buildProductFilter(query, { publicOnly = true } = {}) {
  const filter = {};

  if (publicOnly) {
    const [approvedStoreIds, activeCategoryIds] = await Promise.all([
      stores.distinct("_id", { status: "approved" }),
      categories.distinct("_id", { status: "active" }),
    ]);
    filter.status = "active";
    filter.storeId = { $in: approvedStoreIds };
    filter.categoryId = { $in: activeCategoryIds };
  } else if (typeof query.status === "string" && ["active", "inactive"].includes(query.status)) {
    filter.status = query.status;
  }

  if (typeof query.search === "string" && query.search.trim()) {
    const regex = new RegExp(escapeRegex(query.search.trim().slice(0, 80)), "i");
    filter.name = regex;
  }

  if (typeof query.category === "string" && query.category.trim()) {
    const { category } = await resolveCategoryFilter(query.category);
    if (!category || (publicOnly && category.status !== "active")) {
      return { empty: true };
    }
    filter.categoryId = category._id;
  }

  if (!publicOnly && typeof query.storeId === "string" && query.storeId.trim()) {
    const storeId = toObjectId(query.storeId.trim());
    if (!storeId) {
      return { empty: true };
    }
    filter.storeId = storeId;
  }

  const minPrice = parseNumber(query.minPrice ?? "");
  const maxPrice = parseNumber(query.maxPrice ?? "");

  if (Number.isFinite(minPrice) || Number.isFinite(maxPrice)) {
    const range = {};
    if (Number.isFinite(minPrice) && minPrice >= 0) {
      range.$gte = minPrice;
    }
    if (Number.isFinite(maxPrice) && maxPrice >= 0) {
      range.$lte = maxPrice;
    }
    if (Object.keys(range).length > 0) {
      filter.effectivePrice = range;
    }
  }

  if (query.inStock === "true" || query.inStock === "1") {
    filter.stock = { $gt: 0 };
  }

  if (query.discounted === "true" || query.discounted === "1") {
    filter.discountPercent = { $gt: 0 };
  }

  const sortKey =
    typeof query.sort === "string" && SORT_OPTIONS[query.sort] ? query.sort : "newest";

  return { filter, sort: SORT_OPTIONS[sortKey], sortKey };
}

/** Paginated product search shared by the shop page, admin and the AI route. */
export async function queryProducts(query, { publicOnly = true, maxLimit = 60 } = {}) {
  const { page, limit, skip } = parsePagination(query, { defaultLimit: 12, maxLimit });
  const built = await buildProductFilter(query, { publicOnly });

  if (built.empty) {
    return {
      items: [],
      pagination: paginationMeta({ page, limit, total: 0 }),
      sort: "newest",
    };
  }

  const [result] = await products
    .aggregate([
      { $match: built.filter },
      { $sort: built.sort },
      {
        $facet: {
          items: [
            { $skip: skip },
            { $limit: limit },
            {
              $lookup: {
                from: "categories",
                localField: "categoryId",
                foreignField: "_id",
                as: "category",
              },
            },
            {
              $lookup: {
                from: "stores",
                localField: "storeId",
                foreignField: "_id",
                as: "store",
              },
            },
            { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
            { $unwind: { path: "$store", preserveNullAndEmptyArrays: true } },
          ],
          total: [{ $count: "value" }],
        },
      },
    ])
    .toArray();

  const total = result?.total?.[0]?.value ?? 0;
  const items = (result?.items ?? []).map((product) => {
    const card = serializeProductCard(product);
    if (!publicOnly) {
      card.categoryId = product.categoryId?.toString?.() ?? null;
      card.storeId = product.storeId?.toString?.() ?? null;
      card.image = product.image || null;
    }
    return card;
  });

  return {
    items,
    pagination: paginationMeta({ page, limit, total }),
    sort: built.sortKey,
  };
}

/** GET /api/products — public catalogue with search, filters and pagination. */
router.get("/", async (req, res) => {
  try {
    const result = await queryProducts(req.query);
    return res.json(result);
  } catch (error) {
    console.error("Failed to list products:", error);
    return sendError(res, 500, "Unable to load products right now.");
  }
});

/** GET /api/products/:id — public product details. */
router.get("/:id", async (req, res) => {
  const productId = toObjectId(req.params.id);

  if (!productId) {
    return sendError(res, 404, "Product not found.");
  }

  try {
    const [product] = await products
      .aggregate([
        { $match: { _id: productId, status: "active" } },
        {
          $lookup: {
            from: "categories",
            localField: "categoryId",
            foreignField: "_id",
            as: "category",
          },
        },
        {
          $lookup: {
            from: "stores",
            localField: "storeId",
            foreignField: "_id",
            as: "store",
          },
        },
        { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
        { $unwind: { path: "$store", preserveNullAndEmptyArrays: true } },
        { $match: { "store.status": "approved", "category.status": "active" } },
        { $limit: 1 },
      ])
      .toArray();

    if (!product) {
      return sendError(res, 404, "Product not found.");
    }

    return res.json({ product: serializeProductDetail(product) });
  } catch (error) {
    console.error("Failed to load product:", error);
    return sendError(res, 500, "Unable to load this product right now.");
  }
});

/** POST /api/products — store managers add a product to their own store. */
router.post("/", verifyToken, requireManager, async (req, res) => {
  const validation = validateProductInput(req.body);

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  try {
    const store = await stores.findOne({ managerId: req.user._id });

    if (!store) {
      return sendError(res, 403, "Create your store before adding products.");
    }

    if (store.status !== "approved") {
      return sendError(
        res,
        403,
        "Your store must be approved by an admin before you can add products.",
      );
    }

    const category = await categories.findOne({ _id: validation.data.categoryId });

    if (!category) {
      return sendError(res, 400, "The selected category does not exist.");
    }

    const now = new Date();
    const productDoc = {
      storeId: store._id,
      ...validation.data,
      ...applyDerivedProductFields(validation.data),
      sold: 0,
      createdAt: now,
      updatedAt: now,
    };

    const result = await products.insertOne(productDoc);

    return res.status(201).json({
      message: "Product created.",
      productId: result.insertedId.toString(),
    });
  } catch (error) {
    console.error("Failed to create product:", error);
    return sendError(res, 500, "Unable to create this product right now.");
  }
});

/** PATCH /api/products/:id — store owner or admin updates a product. */
router.patch("/:id", verifyToken, requireManagerOrAdmin, async (req, res) => {
  const productId = toObjectId(req.params.id);

  if (!productId) {
    return sendError(res, 404, "Product not found.");
  }

  const validation = validateProductInput(req.body, { partial: true });

  if (validation.error) {
    return sendError(res, 400, validation.error);
  }

  if (Object.keys(validation.data).length === 0) {
    return sendError(res, 400, "No changes were provided.");
  }

  try {
    const product = await products.findOne({ _id: productId });

    if (!product) {
      return sendError(res, 404, "Product not found.");
    }

    if (req.user.role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });

      if (!store || !store._id.equals(product.storeId)) {
        return sendError(res, 403, "You can only modify products that belong to your store.");
      }
    }

    const updates = { ...validation.data };

    if (updates.categoryId) {
      const category = await categories.findOne({ _id: updates.categoryId });
      if (!category) {
        return sendError(res, 400, "The selected category does not exist.");
      }
    }

    const nextPrice = updates.price ?? product.price;
    const nextDiscount =
      updates.discountPrice !== undefined ? updates.discountPrice : product.discountPrice;

    if (nextDiscount !== null && nextDiscount !== undefined && nextDiscount >= nextPrice) {
      return sendError(res, 400, "Discount price must be lower than the regular price.");
    }

    const derived = applyDerivedProductFields(updates, product);

    // If price/discount changed, recalculate effective price from the merged doc.
    const mergedPrice = nextPrice;
    const mergedDiscount = nextDiscount ?? null;
    derived.effectivePrice = getEffectivePrice({ price: mergedPrice, discountPrice: mergedDiscount });
    derived.discountPercent = getDiscountPercent({ price: mergedPrice, discountPrice: mergedDiscount });

    await products.updateOne(
      { _id: productId },
      { $set: { ...updates, ...derived, updatedAt: new Date() } },
    );

    return res.json({ message: "Product updated." });
  } catch (error) {
    console.error("Failed to update product:", error);
    return sendError(res, 500, "Unable to update this product right now.");
  }
});

/** DELETE /api/products/:id — store owner or admin removes a product. */
router.delete("/:id", verifyToken, requireManagerOrAdmin, async (req, res) => {
  const productId = toObjectId(req.params.id);

  if (!productId) {
    return sendError(res, 404, "Product not found.");
  }

  try {
    const product = await products.findOne({ _id: productId });

    if (!product) {
      return sendError(res, 404, "Product not found.");
    }

    if (req.user.role === "manager") {
      const store = await stores.findOne({ managerId: req.user._id });

      if (!store || !store._id.equals(product.storeId)) {
        return sendError(res, 403, "You can only delete products that belong to your store.");
      }
    }

    await products.deleteOne({ _id: productId });
    await carts.updateMany(
      { "items.productId": productId },
      { $pull: { items: { productId } } },
    );

    return res.json({ message: "Product deleted." });
  } catch (error) {
    console.error("Failed to delete product:", error);
    return sendError(res, 500, "Unable to delete this product right now.");
  }
});

export default router;
